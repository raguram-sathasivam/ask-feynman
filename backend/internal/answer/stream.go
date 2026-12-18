package answer

import (
	"strconv"
	"unicode/utf16"
	"unicode/utf8"
)

// Stream reads a reply as it is written and passes on the readable part:
// the text of core_idea, explanation and reading_on, decoded from JSON and
// joined the way Markdown joins them. Diagrams are not streamed; they appear
// with the final, validated answer. Stream never validates: text it emits
// may still belong to a reply that Parse rejects.
type Stream struct {
	emit func(string)

	depth   int  // object/array nesting; the answer object is depth 1
	inStr   bool // inside a string literal
	isKey   bool // that string is a key of the answer object
	wantKey bool // the next string at depth 1 is a key
	key     []byte
	field   string // text field whose value is being read, or ""
	started bool   // some field text has been emitted

	esc  []byte // an escape sequence read so far, starting with '\\'
	high rune   // a UTF-16 high surrogate waiting for its pair
	out  []byte // decoded text not yet emitted (may end inside a rune)
}

// NewStream returns a Stream that sends readable text to emit.
func NewStream(emit func(string)) *Stream { return &Stream{emit: emit} }

var prefixes = map[string]string{
	"core_idea":   "\n\n",
	"explanation": "\n\n",
	"reading_on":  "\n\n## Reading on\n\n",
}

// Write consumes the next piece of the raw reply.
func (s *Stream) Write(piece string) {
	for i := 0; i < len(piece); i++ {
		s.byte(piece[i])
	}
	s.flush()
}

func (s *Stream) byte(b byte) {
	if s.inStr {
		s.strByte(b)
		return
	}
	switch b {
	case '{', '[':
		s.depth++
		if s.depth == 1 {
			s.wantKey = b == '{'
		}
	case '}', ']':
		s.depth--
	case ',':
		if s.depth == 1 {
			s.wantKey = true
		}
	case ':':
		if s.depth == 1 {
			s.wantKey = false
		}
	case '"':
		s.inStr = true
		switch {
		case s.depth == 1 && s.wantKey:
			s.isKey, s.key = true, s.key[:0]
		case s.depth == 1:
			if p, ok := prefixes[string(s.key)]; ok {
				s.field = string(s.key)
				if !s.started {
					p = p[2:] // nothing came before: no blank line
				}
				s.out = append(s.out, p...)
				s.started = true
			}
		}
	}
}

func (s *Stream) strByte(b byte) {
	if len(s.esc) > 0 {
		s.esc = append(s.esc, b)
		s.escape()
		return
	}
	switch b {
	case '\\':
		s.esc = append(s.esc[:0], b)
	case '"':
		s.endHigh()
		s.inStr, s.isKey, s.field = false, false, ""
	default:
		s.endHigh()
		s.put(b)
	}
}

// put adds one decoded byte to the key being read or to the text field.
func (s *Stream) put(b byte) {
	switch {
	case s.isKey:
		s.key = append(s.key, b)
	case s.field != "":
		s.out = append(s.out, b)
	}
}

func (s *Stream) putRune(r rune) {
	var buf [utf8.UTFMax]byte
	n := utf8.EncodeRune(buf[:], r)
	for _, b := range buf[:n] {
		s.put(b)
	}
}

// endHigh writes a high surrogate that was not followed by its pair.
func (s *Stream) endHigh() {
	if s.high != 0 {
		s.putRune(utf8.RuneError)
		s.high = 0
	}
}

// escape decodes s.esc once it is complete.
func (s *Stream) escape() {
	if s.esc[1] != 'u' {
		simple := map[byte]rune{'"': '"', '\\': '\\', '/': '/', 'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t'}
		s.endHigh()
		if r, ok := simple[s.esc[1]]; ok {
			s.putRune(r)
		} else {
			s.putRune(utf8.RuneError)
		}
		s.esc = s.esc[:0]
		return
	}
	if len(s.esc) < 6 {
		return // \uXXXX still incomplete
	}
	v, err := strconv.ParseUint(string(s.esc[2:6]), 16, 16)
	s.esc = s.esc[:0]
	r := rune(v)
	switch {
	case err != nil:
		s.endHigh()
		s.putRune(utf8.RuneError)
	case utf16.IsSurrogate(r) && r < 0xdc00:
		s.endHigh()
		s.high = r
	case utf16.IsSurrogate(r):
		if s.high != 0 {
			s.putRune(utf16.DecodeRune(s.high, r))
			s.high = 0
		} else {
			s.putRune(utf8.RuneError)
		}
	default:
		s.endHigh()
		s.putRune(r)
	}
}

// flush emits the decoded text, holding back a rune that is not complete yet.
func (s *Stream) flush() {
	n := len(s.out)
	for i := n - 1; i >= 0 && i >= n-utf8.UTFMax; i-- {
		if utf8.RuneStart(s.out[i]) {
			if !utf8.FullRune(s.out[i:]) {
				n = i
			}
			break
		}
	}
	if n > 0 && s.emit != nil {
		s.emit(string(s.out[:n]))
	}
	s.out = append(s.out[:0], s.out[n:]...)
}
