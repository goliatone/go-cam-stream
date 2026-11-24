package maccamera

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/textproto"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

const (
	rtcpCorrection = 120*time.Millisecond + 771*time.Microsecond
	rtcpJumpPacket = 505 // At RTP time 10.100s, after 10.080s.
	rtcpReadCount  = rtcpJumpPacket + 45
)

// Use the actual RTSP and RTP demuxers from the pinned pack. A full A/V reader
// is the positive control for the fixture, using the former verifier options.
func TestAudioActualRuntimeRTCP(t *testing.T) {
	tools := os.Getenv("CAMSTREAM_AUDIO_RUNTIME")
	if tools == "" {
		t.Skip("set CAMSTREAM_AUDIO_RUNTIME to the verified runtime tools directory")
	}
	s := testService(t)
	s.Tools.FFprobe = filepath.Join(tools, "ffprobe")
	c, secret, err := load(s.Dir)
	if err != nil {
		t.Fatal(err)
	}
	c.Port = serveRTCPCorrection(t, c.Path, secret)
	path := filepath.Join(t.TempDir(), "av.ffconcat")
	source := fmt.Sprintf(`ffconcat version 1.0
file 'rtsp://%s:%s@127.0.0.1:%d/%s'
option rtsp_transport tcp
option rw_timeout 5000000
option probesize 32768
option analyzeduration 500000
`, secret.Username, secret.Password, c.Port, c.Path)
	if err = writePrivate(path, []byte(source)); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, s.Tools.FFprobe, "-v", "error",
		"-protocol_whitelist", "file,tcp,rtsp,rtp,udp", "-f", "concat", "-safe", "0", "-i", path,
		"-read_intervals", fmt.Sprintf("%%+#%d", rtcpReadCount), "-select_streams", "a:0", "-show_packets",
		"-show_entries", "packet=codec_type,pts_time,duration_time:packet_side_data=", "-of", "compact=p=0").Output()
	if err != nil {
		t.Fatalf("A/V control probe: %v", err)
	}
	var previous, jump float64
	var count int
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		pts, ok := audioPacketTime(line)
		if !ok {
			t.Fatal("invalid packet output from A/V control")
		}
		count++
		if count > 1 && pts < previous {
			jump = pts - previous
		}
		previous = pts
	}
	if expected := (20*time.Millisecond - rtcpCorrection).Seconds(); count != rtcpReadCount || math.Abs(jump-expected) > 1.0/48000 {
		t.Fatalf("A/V control read %d packets with a %.6fs step; want %d packets and %.6fs step", count, jump, rtcpReadCount, expected)
	}
	t.Logf("A/V control reproduced the backward audio PTS step of %.6fs", jump)

	c.Port = serveRTCPCorrection(t, c.Path, secret)
	var progress audioProgress
	observer, err := s.observeAudio(c, secret, t.TempDir(), &progress)
	if err != nil {
		t.Fatal(err)
	}
	defer observer.close()
	deadline := time.NewTimer(8 * time.Second)
	defer deadline.Stop()
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for progress.packets.Load() < rtcpReadCount {
		select {
		case err := <-observer.done:
			t.Fatalf("audio verification failed after %d packets: %v", progress.packets.Load(), err)
		case <-deadline.C:
			t.Fatalf("audio verifier read only %d packets", progress.packets.Load())
		case <-ticker.C:
		}
	}
	t.Logf("the audio-only verifier accepted %d advancing packets", progress.packets.Load())
	select {
	case err := <-observer.done:
		if !errors.Is(err, audioFailure("audio_stalled")) {
			t.Fatalf("expected a stall after RTP stopped, got %v", err)
		}
	case <-deadline.C:
		t.Fatal("the verifier did not detect that RTP had stopped")
	}
}

func serveRTCPCorrection(t *testing.T, path string, secret credentials) int {
	t.Helper()
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr, ok := listener.Addr().(*net.TCPAddr)
	if !ok {
		closePreviewIO(listener)
		t.Fatal("expected a TCP listener")
	}
	done := make(chan error, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			done <- err
			return
		}
		defer closePreviewIO(conn)
		if err := conn.SetDeadline(time.Now().Add(10 * time.Second)); err != nil {
			done <- err
			return
		}
		done <- playRTCPCorrection(conn, path, secret)
	}()
	t.Cleanup(func() {
		closePreviewIO(listener)
		if err := <-done; err != nil {
			t.Errorf("RTSP fixture: %v", err)
		}
	})
	return addr.Port
}

// A single TCP RTSP subscriber gets H.264 and Opus in the SDP and negotiates
// each track independently. The fixture authenticates DESCRIBE like the relay.
func playRTCPCorrection(conn net.Conn, path string, secret credentials) error {
	const sdp = "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=Clock correction\r\nt=0 0\r\na=control:*\r\n" +
		"m=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\na=fmtp:96 packetization-mode=1;sprop-parameter-sets=Z0LACtolsBEAAAMAAQAAAwAyjxImoA==,aM4PyA==\r\na=control:video\r\n" +
		"m=audio 0 RTP/AVP 97\r\na=rtpmap:97 opus/48000/2\r\na=control:audio\r\n"
	auth := "Basic " + base64.StdEncoding.EncodeToString([]byte(secret.Username+":"+secret.Password))
	connReader := textproto.NewReader(bufio.NewReader(conn))
	channels := make(map[string]byte, 2)
	for {
		line, err := connReader.ReadLine()
		if err != nil {
			return err
		}
		request := strings.Fields(line)
		if len(request) != 3 || request[2] != "RTSP/1.0" {
			return fmt.Errorf("invalid RTSP request")
		}
		headers, err := connReader.ReadMIMEHeader()
		if err != nil {
			return err
		}
		status, reply := "200 OK", ""
		switch request[0] {
		case "OPTIONS":
			reply = "Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN\r\n\r\n"
		case "DESCRIBE":
			if headers.Get("Authorization") != auth {
				status, reply = "401 Unauthorized", "WWW-Authenticate: Basic realm=\"clock-fixture\"\r\n\r\n"
			} else {
				reply = fmt.Sprintf("Content-Type: application/sdp\r\nContent-Base: rtsp://%s/%s/\r\nContent-Length: %d\r\n\r\n%s", conn.LocalAddr(), path, len(sdp), sdp)
			}
		case "SETUP":
			_, track, _ := strings.Cut(request[1], "/"+path+"/")
			transport := headers.Get("Transport")
			_, interleaved, _ := strings.Cut(transport, "interleaved=")
			var rtp, rtcp byte
			if _, err := fmt.Sscanf(interleaved, "%d-%d", &rtp, &rtcp); err != nil || rtp == 255 || rtcp != rtp+1 ||
				(track != "audio" && track != "video") {
				return fmt.Errorf("expected TCP interleaved SETUP for an offered track")
			}
			channels[track] = rtp
			reply = fmt.Sprintf("Transport: RTP/AVP/TCP;unicast;interleaved=%d-%d\r\nSession: 12345678\r\n\r\n", rtp, rtcp)
		case "PLAY":
			reply = "Session: 12345678\r\nRange: npt=0.000-\r\n\r\n"
		default:
			return fmt.Errorf("unexpected RTSP method")
		}
		if _, err := fmt.Fprintf(conn, "RTSP/1.0 %s\r\nCSeq: %s\r\n%s", status, headers.Get("CSeq"), reply); err != nil {
			return err
		}
		if request[0] == "PLAY" {
			audio, hasAudio := channels["audio"]
			video, hasVideo := channels["video"]
			if !hasAudio {
				return fmt.Errorf("the RTSP client did not subscribe to audio")
			}
			if err := writeRTCPStream(conn, audio, video, hasVideo); err != nil {
				return err
			}
			// Keep the live publisher open while the subscriber verifies
			// progress. A genuine observer EOF is itself a capture failure.
			_, err := io.Copy(io.Discard, connReader.R)
			if errors.Is(err, syscall.ECONNRESET) {
				return nil // The client can close with unread media in its TCP receive buffer.
			}
			return err
		}
	}
}

func writeRTCPStream(conn net.Conn, audio, video byte, hasVideo bool) error {
	const audioBase, videoBase = 90000, 180000
	// One synthetic black 32x32 H.264 IDR, with SPS/PPS advertised in SDP.
	idr := []byte{0x65, 0x88, 0x84, 0x3a, 0x26, 0x28, 0x00, 0x09, 0x02, 0xc9, 0xd7, 0x5e}
	silence := []byte{0xf8, 0xff, 0xfe} // 20 ms of Opus silence at 48 kHz.
	var stream bytes.Buffer
	for i := range rtcpReadCount + 160 {
		ts := uint32(audioBase + 960*i)
		switch i {
		case 0:
			appendInterleaved(&stream, audio+1, rtcpSenderReport(ts, 0, 0))
		case rtcpJumpPacket:
			elapsed := time.Duration(i)*20*time.Millisecond - rtcpCorrection
			appendInterleaved(&stream, audio+1, rtcpSenderReport(ts, elapsed, uint32(i)))
		}
		appendInterleaved(&stream, audio, rtpFixturePacket(97, uint16(i+1), ts, 1, silence))
		if hasVideo && i%2 == 0 {
			appendInterleaved(&stream, video, rtpFixturePacket(96, uint16(i/2+1), uint32(videoBase+1800*i), 2, idr))
		}
	}
	_, err := stream.WriteTo(conn)
	return err
}

func rtcpSenderReport(timestamp uint32, elapsed time.Duration, sent uint32) []byte {
	const ntpEpoch = 3900000000
	ntp := uint64(ntpEpoch)<<32 + (uint64(elapsed/time.Microsecond)<<32)/1000000
	sr := binary.BigEndian.AppendUint32([]byte{0x80, 200, 0, 6}, 1) // RTCP SR, SSRC 1.
	sr = binary.BigEndian.AppendUint64(sr, ntp)
	sr = binary.BigEndian.AppendUint32(sr, timestamp)
	sr = binary.BigEndian.AppendUint32(sr, sent)
	return binary.BigEndian.AppendUint32(sr, sent*3)
}

func rtpFixturePacket(payloadType byte, seq uint16, timestamp, ssrc uint32, payload []byte) []byte {
	packet := binary.BigEndian.AppendUint16([]byte{0x80, 0x80 | payloadType}, seq)
	packet = binary.BigEndian.AppendUint32(packet, timestamp)
	packet = binary.BigEndian.AppendUint32(packet, ssrc)
	return append(packet, payload...)
}

func appendInterleaved(dst *bytes.Buffer, channel byte, packet []byte) {
	header := binary.BigEndian.AppendUint16([]byte{'$', channel}, uint16(len(packet)))
	dst.Write(header)
	dst.Write(packet)
}
