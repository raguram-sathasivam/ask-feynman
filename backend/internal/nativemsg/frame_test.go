package nativemsg

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"testing"
)

func TestRoundTrip(t *testing.T) {
	var buf bytes.Buffer
	msgs := []string{`{"type":"status","id":"a"}`, `{"type":"cancel","id":"b"}`}
	for _, m := range msgs {
		if err := WriteFrame(&buf, []byte(m)); err != nil {
			t.Fatal(err)
		}
	}
	if got := binary.LittleEndian.Uint32(buf.Bytes()[:4]); got != uint32(len(msgs[0])) {
		t.Fatalf("header = %d, want little-endian %d", got, len(msgs[0]))
	}
	for _, want := range msgs {
		got, err := ReadFrame(&buf, MaxIncoming)
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != want {
			t.Fatalf("got %q want %q", got, want)
		}
	}
	if _, err := ReadFrame(&buf, MaxIncoming); err != io.EOF {
		t.Fatalf("want clean EOF, got %v", err)
	}
}

func TestOversizedHeaderIsRejectedWithoutReadingBody(t *testing.T) {
	var hdr [4]byte
	binary.LittleEndian.PutUint32(hdr[:], MaxIncoming+1)
	_, err := ReadFrame(bytes.NewReader(hdr[:]), MaxIncoming)
	if !errors.Is(err, ErrTooLarge) {
		t.Fatalf("want ErrTooLarge, got %v", err)
	}
}

func TestTruncatedFrames(t *testing.T) {
	if _, err := ReadFrame(bytes.NewReader([]byte{5, 0}), MaxIncoming); err != io.ErrUnexpectedEOF {
		t.Fatalf("short header: got %v", err)
	}
	if _, err := ReadFrame(bytes.NewReader([]byte{5, 0, 0, 0, 'a', 'b'}), MaxIncoming); err != io.ErrUnexpectedEOF {
		t.Fatalf("short body: got %v", err)
	}
	if _, err := ReadFrame(bytes.NewReader([]byte{0, 0, 0, 0}), MaxIncoming); !errors.Is(err, ErrEmpty) {
		t.Fatalf("empty frame: got %v", err)
	}
}

func TestWriteRejectsChromeOversize(t *testing.T) {
	err := WriteFrame(io.Discard, bytes.Repeat([]byte("a"), MaxOutgoing+1))
	if !errors.Is(err, ErrTooLarge) {
		t.Fatalf("want ErrTooLarge, got %v", err)
	}
}
