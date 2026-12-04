import asyncio
import base64
import contextlib
import hashlib
import ipaddress
import json
import os
import re
import resource
import socket
import sys
import time


MAX_ENTRIES = 2048
MAX_REPLAY_SECONDS = 60
FINALIZATION_DELAY_SECONDS = 60
QUERY_PADDING_SECONDS = 180
READ_METHODS = {
    'getDeviceInfo', 'get_device_info', 'getSdCardStatus', 'getUserID',
    'searchVideoWithUTC', 'getClockStatus', 'get_device_time', 'getAudioConfig',
}


class ArchiveError(Exception):
    pass


def restrict_connections(host):
    for name in ('connect', 'connect_ex'):
        original = getattr(socket.socket, name)

        def local_connect(sock, destination, original=original):
            if not isinstance(destination, tuple) or destination[0] != host or destination[1] not in (443, 8800):
                raise OSError('Destination outside the configured camera')
            return original(sock, destination)

        setattr(socket.socket, name, local_connect)


def identity(camera):
    basic = camera.basicInfo.get('device_info', {}).get('basic_info', camera.basicInfo)
    mac = re.sub('[^a-f0-9]', '', str(basic.get('mac', '')).lower())
    model = str(basic.get('device_model', '')).upper()
    hardware = str(basic.get('hw_version', ''))
    firmware = str(basic.get('sw_version', ''))
    if len(mac) != 12 or model != 'C260' or hardware != '1.0' or firmware != '1.2.3 Build 260805 Rel.20715n':
        raise ArchiveError('identity_unverified')
    return hashlib.sha256(mac.encode('ascii')).hexdigest()


def storage_ready(camera):
    status = camera.getSDCard()
    if not isinstance(status, list):
        return False
    return any(str(card.get('status', '')).lower() == 'normal'
               for entry in status if isinstance(entry, dict)
               for card in entry.values() if isinstance(card, dict))


def list_recordings(camera, request):
    first = request['from']
    end = request['to']
    # The camera can omit a recording that crosses a query boundary. Ask for
    # adjacent segments, then apply the exact interval to our replay slices.
    rows = camera.getRecordingsUTC(first - QUERY_PADDING_SECONDS, end + QUERY_PADDING_SECONDS, 0, MAX_ENTRIES)
    if not isinstance(rows, list):
        raise ArchiveError('source_unavailable')
    if len(rows) >= MAX_ENTRIES:
        raise ArchiveError('capacity_exceeded')
    windows = set()
    finalized_before = request['as_of'] - FINALIZATION_DELAY_SECONDS
    before = tuple(request['before']) if 'before' in request else None
    for row in rows:
        for entry in row.values():
            start, stop = int(entry['startTime']), int(entry['endTime'])
            if start >= stop or stop - start > 86400:
                continue
            for cut in range(start, min(stop, end, finalized_before), MAX_REPLAY_SECONDS):
                segment = (cut, min(cut + MAX_REPLAY_SECONDS, stop))
                if cut >= first and segment[1] <= finalized_before and (before is None or segment < before):
                    windows.add(segment)
    page = sorted(windows, reverse=True)[request['offset']:request['offset'] + request['limit']]
    return {'recordings': [{'start': start, 'end': stop} for start, stop in page]}


async def write_recording(downloader):
    async with asyncio.timeout(65):
        async for _ in downloader.download():
            pass


def run(request):
    host = ipaddress.IPv4Address(request['address'])
    if not host.is_private:
        raise ArchiveError('destination_denied')
    restrict_connections(str(host))
    from importlib.metadata import version
    if version('pytapo') != '3.4.43':
        raise ArchiveError('backend_unavailable')
    from pytapo import Tapo
    from pytapo.media_stream.downloader import Downloader

    class ReadOnlyTapo(Tapo):
        def executeFunction(self, method, params, retry=False):
            if method not in READ_METHODS:
                raise ArchiveError('unsupported_capability')
            return super().executeFunction(method, params, retry)

    password = base64.b64decode(request['password'], validate=True).decode('utf-8')
    camera = ReadOnlyTapo(str(host), 'admin', password, password, retryStok=False,
                          printDebugInformation=False, printWarnInformation=False)
    try:
        if identity(camera) != request['identity']:
            raise ArchiveError('identity_unverified')
        if not storage_ready(camera):
            raise ArchiveError('storage_unavailable')
        if request['operation'] == 'list':
            return list_recordings(camera, request)
        start, end = request['from'], request['to']
        if end - start < 1 or end - start > MAX_REPLAY_SECONDS or end > time.time():
            raise ArchiveError('invalid_argument')
        camera.getUserID()
        correction = camera.getTimeCorrection()
        resource.setrlimit(resource.RLIMIT_FSIZE, (64 << 20, 64 << 20))
        downloader = Downloader(camera, start, end, correction, request['directory'], padding=0,
                                overwriteFiles=False, window_size=50, fileName='recording.ts',
                                stall_timeout=12, output='ts')
        asyncio.run(write_recording(downloader))
        return {}
    finally:
        camera.close()


def main():
    os.umask(0o077)
    request = json.loads(sys.stdin.buffer.read(8192))
    with open(os.devnull, 'w') as quiet, contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
        try:
            result = run(request)
        except ArchiveError as error:
            result = {'error': str(error)}
        except (ImportError, ModuleNotFoundError):
            result = {'error': 'backend_unavailable'}
        except Exception as error:
            message = str(error).lower()
            if 'temporary suspension' in message:
                delay = re.search(r'try again in ([0-9]{1,5}) seconds', message)
                result = {'error': 'camera_busy', 'retry_seconds': int(delay.group(1)) if delay else 1800}
            elif 'invalid authentication data' in message:
                result = {'error': 'authentication_failed', 'retry_seconds': 60}
            else:
                result = {'error': 'source_unavailable'}
    print(json.dumps(result, separators=(',', ':')))


if __name__ == '__main__':
    main()
