package viewer

import (
	"encoding/binary"
	"io"

	cs "github.com/goliatone/go-cam-stream/pkg/camstream"
)

type clipBox struct {
	kind string
	data int64
	end  int64
}

func readClipBox(file io.ReaderAt, offset, end int64) (clipBox, bool) {
	var header [16]byte
	if end-offset < 8 {
		return clipBox{}, false
	}
	if _, err := file.ReadAt(header[:8], offset); err != nil {
		return clipBox{}, false
	}
	length, head := uint64(binary.BigEndian.Uint32(header[:4])), int64(8)
	if length == 1 {
		head = 16
		if end-offset < head {
			return clipBox{}, false
		}
		if _, err := file.ReadAt(header[8:], offset+8); err != nil {
			return clipBox{}, false
		}
		length = binary.BigEndian.Uint64(header[8:])
	}
	if length < uint64(head) || length > uint64(end-offset) {
		return clipBox{}, false
	}
	return clipBox{kind: string(header[4:8]), data: offset + head, end: offset + int64(length)}, true
}

func clipChildren(file io.ReaderAt, parent clipBox, kind string) []clipBox {
	var out []clipBox
	for at := parent.data; at < parent.end; {
		box, ok := readClipBox(file, at, parent.end)
		if !ok {
			return nil
		}
		if box.kind == kind {
			out = append(out, box)
		}
		at = box.end
	}
	return out
}

func clipPath(file io.ReaderAt, box clipBox, kinds ...string) clipBox {
	for _, kind := range kinds {
		found := clipChildren(file, box, kind)
		if len(found) != 1 {
			return clipBox{}
		}
		box = found[0]
	}
	return box
}

func clipUint(file io.ReaderAt, at int64, size int, end int64) uint32 {
	var data [4]byte
	if end-at < int64(size) {
		return 0
	}
	if _, err := file.ReadAt(data[4-size:], at); err != nil {
		return 0
	}
	return binary.BigEndian.Uint32(data[:])
}

func clipVideoTrack(file io.ReaderAt, movie clipBox) uint32 {
	for _, track := range clipChildren(file, movie, "trak") {
		table := clipPath(file, track, "mdia", "minf", "stbl", "stsd")
		// Skip stsd flags/version and entry_count to inspect actual entries.
		table.data += 8
		if len(clipChildren(file, table, "avc1")) != 1 {
			continue
		}
		header := clipPath(file, track, "tkhd")
		offset := int64(12)
		if clipUint(file, header.data, 1, header.end) == 1 {
			offset = 20
		}
		return clipUint(file, header.data+offset, 4, header.end)
	}
	return 0
}

func clipVideoFragment(file io.ReaderAt, fragment clipBox, video uint32) bool {
	for _, track := range clipChildren(file, fragment, "traf") {
		header := clipPath(file, track, "tfhd")
		if clipUint(file, header.data+4, 4, header.end) != video {
			continue
		}
		for _, run := range clipChildren(file, track, "trun") {
			if clipUint(file, run.data+4, 4, run.end) > 0 {
				return true
			}
		}
	}
	return false
}

// clipBoundary validates this pinned worker's fragmented MP4 output and finds
// the last complete fragment. A Stop can interrupt the trailing fragment.
func clipBoundary(file io.ReaderAt, size int64) (int64, error) {
	fail := func() (int64, error) { return 0, cs.NewError(cs.CodeStreamUnavailable, nil) }
	ftyp, ok := readClipBox(file, 0, size)
	if !ok || ftyp.kind != "ftyp" {
		return fail()
	}
	moov, ok := readClipBox(file, ftyp.end, size)
	if !ok || moov.kind != "moov" {
		return fail()
	}
	video := clipVideoTrack(file, moov)
	if video == 0 {
		return fail()
	}
	var saved int64
	videoSeen := false
	for at := moov.end; at < size; {
		moof, ok := readClipBox(file, at, size)
		if !ok || moof.kind != "moof" {
			break
		}
		mdat, ok := readClipBox(file, moof.end, size)
		if !ok || mdat.kind != "mdat" || mdat.end == mdat.data {
			break
		}
		videoSeen = videoSeen || clipVideoFragment(file, moof, video)
		if videoSeen {
			saved = mdat.end
		}
		at = mdat.end
	}
	if saved == 0 {
		return fail()
	}
	return saved, nil
}
