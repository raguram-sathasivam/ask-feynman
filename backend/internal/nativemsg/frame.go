// Package nativemsg implements Chrome Native Messaging framing: each message is
// a 32-bit length in native byte order (little-endian on every supported
// platform) followed by that many bytes of UTF-8 JSON.
package nativemsg

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

const (
	// MaxIncoming bounds a single Chrome -> host message. Chrome allows more,
	// but no valid Ask Feynman request comes close to this.
	MaxIncoming = 8 << 20
	// MaxOutgoing is Chrome's hard limit for a host -> Chrome message.
	MaxOutgoing = 1 << 20
)

var (
	ErrTooLarge = errors.New("native message exceeds size limit")
	ErrEmpty    = errors.New("native message is empty")
)

// ReadFrame reads one framed message. It returns io.EOF only when the stream
// ends cleanly between frames, and io.ErrUnexpectedEOF for a truncated frame.
// A frame larger than max is not consumed and yields ErrTooLarge; the stream
// cannot be resynchronised after that, so callers must stop reading.
func ReadFrame(r io.Reader, max uint32) ([]byte, error) {
	var hdr [4]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return nil, err
	}
	n := binary.LittleEndian.Uint32(hdr[:])
	if n == 0 {
		return nil, ErrEmpty
	}
	if n > max {
		return nil, fmt.Errorf("%w: %d bytes", ErrTooLarge, n)
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		if err == io.EOF {
			err = io.ErrUnexpectedEOF
		}
		return nil, err
	}
	return buf, nil
}

// WriteFrame writes one framed message in a single Write call.
func WriteFrame(w io.Writer, msg []byte) error {
	if len(msg) == 0 {
		return ErrEmpty
	}
	if len(msg) > MaxOutgoing {
		return fmt.Errorf("%w: %d bytes", ErrTooLarge, len(msg))
	}
	buf := make([]byte, 4+len(msg))
	binary.LittleEndian.PutUint32(buf, uint32(len(msg)))
	copy(buf[4:], msg)
	_, err := w.Write(buf)
	return err
}
