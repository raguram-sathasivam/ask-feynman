// Package protocol defines the narrow typed messages exchanged between the
// extension and the backend, and validates every incoming message.
//
// Requests (extension -> backend):
//
//	{"type":"status","id":"..."}
//	{"type":"explain","id":"...","selection":{...}}
//	{"type":"cancel","id":"..."}
//
// Responses (backend -> extension): status, delta, retry, result, error,
// cancelled. While an answer is written, zero or more "delta" messages carry
// its next pieces. "retry" means the reply failed the answer check and is
// being asked for again: text received so far is void. The final "result"
// always carries the whole, validated answer.
// Anything else is rejected. There is deliberately no field for a system
// prompt, model, URL, header, file path or command.
package protocol

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg" // register decoders used by DecodeConfig
	_ "image/png"
	"regexp"
	"strings"
	"unicode/utf8"
)

// Limits on what a single request may carry.
const (
	MaxTargetChars  = 8000
	MaxContextChars = 2000 // each of before / after
	MaxTitleChars   = 300
	MaxURLChars     = 2048
	MaxTrailItems   = 6
	MaxTrailChars   = 200  // each section heading in the trail
	MaxEarlierChars = 6000 // page text before the selection
	MaxLaterChars   = 2000 // page text after the selection
	MaxLangChars    = 40
	MaxExcerptChars = 1500 // opening text of the page, for the page check
	MaxSignalChars  = 60   // each short metadata value in the page signals
	MaxLDTypes      = 10
	MaxSignalCount  = 1_000_000
	MaxImageBytes   = 1536 * 1024 // decoded bytes per image
	MaxImageSide    = 2048
	MaxImagePixels  = 4 << 20
	MinImageSide    = 4
)

const (
	TypeStatus    = "status"
	TypeExplain   = "explain"
	TypeCancel    = "cancel"
	TypeDelta     = "delta"
	TypeRetry     = "retry"
	TypeResult    = "result"
	TypeError     = "error"
	TypeCancelled = "cancelled"
)

// Error codes shared with the extension (extension/src/shared/protocol.ts).
const (
	CodeInvalidRequest     = "invalid_request"
	CodeMessageTooLarge    = "message_too_large"
	CodeDuplicateRequest   = "duplicate_request"
	CodeBusy               = "busy"
	CodeMissingCredentials = "missing_credentials"
	CodeInvalidCredentials = "invalid_credentials"
	CodeInsufficientCredit = "insufficient_credits"
	CodeRateLimited        = "rate_limited"
	CodeModelUnavailable   = "model_unavailable"
	CodeImageUnsupported   = "image_unsupported"
	CodeContentRejected    = "content_rejected"
	CodeUpstreamTimeout    = "upstream_timeout"
	CodeUpstreamError      = "upstream_error"
	CodeConnectionFailed   = "connection_failed"
	CodeBadUpstream        = "bad_upstream_response"
	CodeEmptyAnswer        = "empty_answer"
	CodeInvalidReply       = "invalid_reply"
	CodeNotArticle         = "not_an_article"
	CodeInternal           = "internal"
)

var idPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// Request is a validated incoming message.
type Request struct {
	Type      string
	ID        string
	Selection *Selection // only for explain
}

// Selection is what the reader pointed at. Exactly one of Text or Target is set.
type Selection struct {
	Kind    string         `json:"kind"` // "text" | "image"
	Text    *TextSelection `json:"text,omitempty"`
	Target  *ImageInput    `json:"target,omitempty"`
	Context *ImageInput    `json:"context,omitempty"`
	// Page describes the page around the selection, for either kind.
	Page *PageContext `json:"page,omitempty"`
	// Gate, when present, asks the backend to check that the page is an
	// article before explaining. The extension leaves it out when its own
	// site lists, a cached verdict or the reader already decided.
	Gate *GateInput `json:"gate,omitempty"`
}

// Verdicts from the extension's page rules (and from the page check).
const (
	KindArticle = "article"
	KindShop    = "product_or_shop"
	KindFeed    = "feed_or_social"
	KindOther   = "other"
	KindUnsure  = "unsure" // rules only
)

// GateInput is what the page check sees: measurements of the page, its
// opening text, and the extension's rule-based verdict to fall back on.
type GateInput struct {
	Signals PageSignals `json:"signals"`
	Excerpt string      `json:"excerpt,omitempty"`
	Rules   string      `json:"rules"`
}

// PageSignals are counts and labels taken from the page, never its text.
type PageSignals struct {
	OGType      string   `json:"og_type,omitempty"`
	LDTypes     []string `json:"ld_types,omitempty"`
	Generator   string   `json:"generator,omitempty"`
	HasArticle  bool     `json:"has_article"`
	Words       int      `json:"words"`
	Paragraphs  int      `json:"paragraphs"`
	Headings    int      `json:"headings"`
	CodeBlocks  int      `json:"code_blocks"`
	Math        int      `json:"math"`
	Prices      int      `json:"prices"`
	BuyButtons  int      `json:"buy_buttons"`
	Posts       int      `json:"posts"`        // repeated article/post elements
	LinkDensity float64  `json:"link_density"` // link text / all text, 0..1
}

// GateVerdict reports how the page check decided; sent back with the
// result or the not_an_article error so the extension can show and cache it.
type GateVerdict struct {
	Kind        string  `json:"kind"`
	Probability float64 `json:"probability,omitempty"`
	By          string  `json:"by"` // "model" | "rules"
}

// PageContext is what the reader has around the selection: where they are
// and what they have just read. It is never the selection itself, and for
// text selections it never repeats the local Before/After context.
type PageContext struct {
	Title   string   `json:"title,omitempty"`
	URL     string   `json:"url,omitempty"`
	Trail   []string `json:"trail,omitempty"`   // section headings, outermost first
	Earlier string   `json:"earlier,omitempty"` // page text before the selection
	Later   string   `json:"later,omitempty"`   // page text after the selection
}

// TextSelection keeps the exact selected target separate from bounded context.
type TextSelection struct {
	Target   string `json:"target"`
	Before   string `json:"before,omitempty"`
	After    string `json:"after,omitempty"`
	Format   string `json:"format"` // "prose" | "code" | "math"
	Language string `json:"language,omitempty"`
	// Notation is the accessible notation (TeX or MathML text) of the
	// enclosing expression when the target sits inside rendered math.
	Notation string `json:"notation,omitempty"`
}

// ImageInput is one locally cropped region, base64-encoded without a data: prefix.
type ImageInput struct {
	Mime   string `json:"mime"`
	Data   string `json:"data"`
	Width  int    `json:"width"`
	Height int    `json:"height"`

	decoded []byte
}

// Bytes returns the validated decoded image bytes.
func (i *ImageInput) Bytes() []byte { return i.decoded }

// DecodeError is returned for any malformed or out-of-bounds request. ID is
// set when the request id could be recovered, so the caller can answer it.
type DecodeError struct {
	ID     string
	Reason string
}

func (e *DecodeError) Error() string { return "invalid request: " + e.Reason }

func bad(id, format string, args ...any) *DecodeError {
	return &DecodeError{ID: id, Reason: fmt.Sprintf(format, args...)}
}

func strictUnmarshal(raw []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return err
	}
	if dec.More() {
		return errors.New("trailing data")
	}
	return nil
}

// Decode parses and validates one incoming message.
func Decode(raw []byte) (*Request, error) {
	if !utf8.Valid(raw) {
		return nil, bad("", "message is not UTF-8")
	}
	var env struct {
		Type string `json:"type"`
		ID   string `json:"id"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return nil, bad("", "message is not a JSON object")
	}
	id := env.ID
	if !idPattern.MatchString(id) {
		return nil, bad("", "missing or malformed id")
	}
	switch env.Type {
	case TypeStatus, TypeCancel:
		var m struct {
			Type string `json:"type"`
			ID   string `json:"id"`
		}
		if err := strictUnmarshal(raw, &m); err != nil {
			return nil, bad(id, "unexpected fields in %s", env.Type)
		}
		return &Request{Type: env.Type, ID: id}, nil
	case TypeExplain:
		var m struct {
			Type      string     `json:"type"`
			ID        string     `json:"id"`
			Selection *Selection `json:"selection"`
		}
		if err := strictUnmarshal(raw, &m); err != nil {
			return nil, bad(id, "malformed explain request")
		}
		if m.Selection == nil {
			return nil, bad(id, "missing selection")
		}
		if err := m.Selection.validate(); err != nil {
			return nil, bad(id, "%s", err.Error())
		}
		return &Request{Type: TypeExplain, ID: id, Selection: m.Selection}, nil
	default:
		return nil, bad(id, "unknown message type")
	}
}

func (s *Selection) validate() error {
	if s.Page != nil {
		if err := s.Page.validate(); err != nil {
			return err
		}
	}
	if s.Gate != nil {
		if err := s.Gate.validate(); err != nil {
			return err
		}
	}
	switch s.Kind {
	case "text":
		if s.Text == nil || s.Target != nil || s.Context != nil {
			return errors.New("text selection must carry only text")
		}
		return s.Text.validate()
	case "image":
		if s.Target == nil || s.Text != nil {
			return errors.New("image selection must carry a target image")
		}
		if err := s.Target.validate(); err != nil {
			return fmt.Errorf("target image: %w", err)
		}
		if s.Context != nil {
			if err := s.Context.validate(); err != nil {
				return fmt.Errorf("context image: %w", err)
			}
		}
		return nil
	default:
		return errors.New("unknown selection kind")
	}
}

func runeLen(s string) int { return utf8.RuneCountInString(s) }

func (t *TextSelection) validate() error {
	if strings.TrimSpace(t.Target) == "" {
		return errors.New("empty target text")
	}
	if runeLen(t.Target) > MaxTargetChars {
		return fmt.Errorf("target text longer than %d characters", MaxTargetChars)
	}
	if runeLen(t.Before) > MaxContextChars || runeLen(t.After) > MaxContextChars || runeLen(t.Notation) > MaxContextChars {
		return fmt.Errorf("context longer than %d characters", MaxContextChars)
	}
	if runeLen(t.Language) > MaxLangChars {
		return errors.New("language tag too long")
	}
	switch t.Format {
	case "prose", "code", "math":
	default:
		return errors.New("unknown text format")
	}
	return nil
}

func (p *PageContext) validate() error {
	if runeLen(p.Title) > MaxTitleChars {
		return errors.New("page title too long")
	}
	if len(p.URL) > MaxURLChars {
		return errors.New("page address too long")
	}
	if p.URL != "" && !strings.HasPrefix(p.URL, "https://") && !strings.HasPrefix(p.URL, "http://") {
		return errors.New("page address must be http or https")
	}
	if len(p.Trail) > MaxTrailItems {
		return errors.New("too many section headings")
	}
	for _, h := range p.Trail {
		if runeLen(h) > MaxTrailChars {
			return errors.New("section heading too long")
		}
	}
	if runeLen(p.Earlier) > MaxEarlierChars || runeLen(p.Later) > MaxLaterChars {
		return errors.New("page context too long")
	}
	return nil
}

func (g *GateInput) validate() error {
	switch g.Rules {
	case KindArticle, KindShop, KindFeed, KindUnsure:
	default:
		return errors.New("unknown page-rules verdict")
	}
	if runeLen(g.Excerpt) > MaxExcerptChars {
		return errors.New("page excerpt too long")
	}
	s := g.Signals
	if runeLen(s.OGType) > MaxSignalChars || runeLen(s.Generator) > MaxSignalChars || len(s.LDTypes) > MaxLDTypes {
		return errors.New("page signals too long")
	}
	for _, t := range s.LDTypes {
		if runeLen(t) > MaxSignalChars {
			return errors.New("page signals too long")
		}
	}
	for _, n := range []int{s.Words, s.Paragraphs, s.Headings, s.CodeBlocks, s.Math, s.Prices, s.BuyButtons, s.Posts} {
		if n < 0 || n > MaxSignalCount {
			return errors.New("page signal out of range")
		}
	}
	if !(s.LinkDensity >= 0 && s.LinkDensity <= 1) {
		return errors.New("page signal out of range")
	}
	return nil
}

func (i *ImageInput) validate() error {
	var format string
	switch i.Mime {
	case "image/png":
		format = "png"
	case "image/jpeg":
		format = "jpeg"
	default:
		return errors.New("unsupported image type")
	}
	if base64.StdEncoding.DecodedLen(len(i.Data)) > MaxImageBytes+3 {
		return fmt.Errorf("image larger than %d bytes", MaxImageBytes)
	}
	data, err := base64.StdEncoding.DecodeString(i.Data)
	if err != nil {
		return errors.New("image is not valid base64")
	}
	if len(data) > MaxImageBytes {
		return fmt.Errorf("image larger than %d bytes", MaxImageBytes)
	}
	cfg, got, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || got != format {
		return errors.New("image content does not match its type")
	}
	if cfg.Width != i.Width || cfg.Height != i.Height {
		return errors.New("image dimensions do not match")
	}
	if cfg.Width < MinImageSide || cfg.Height < MinImageSide {
		return errors.New("image region too small")
	}
	if cfg.Width > MaxImageSide || cfg.Height > MaxImageSide || cfg.Width*cfg.Height > MaxImagePixels {
		return errors.New("image dimensions too large")
	}
	i.decoded = data
	return nil
}

// Outgoing messages.

type Status struct {
	Type        string `json:"type"`
	ID          string `json:"id"`
	Ready       bool   `json:"ready"`
	Model       string `json:"model"`
	Credentials string `json:"credentials"` // "present" | "missing"
	Gate        string `json:"gate"`        // page-check key: "present" | "missing"
	Version     string `json:"version"`
}

// Delta is the next piece of an answer that is still being written.
type Delta struct {
	Type string `json:"type"`
	ID   string `json:"id"`
	Text string `json:"text"`
}

// Retry says the reply failed the answer check and a second one is coming.
type Retry struct {
	Type     string `json:"type"`
	ID       string `json:"id"`
	Problems string `json:"problems"`
}

// Result is a validated answer: Text is its Markdown, JSON the reply itself,
// Attempts how many replies it took (1, or 2 after a retry).
type Result struct {
	Type     string          `json:"type"`
	ID       string          `json:"id"`
	Text     string          `json:"text"`
	JSON     json.RawMessage `json:"json,omitempty"`
	Attempts int             `json:"attempts,omitempty"`
	Model    string          `json:"model"`
	Gate     *GateVerdict    `json:"gate,omitempty"`
}

type Error struct {
	Type    string       `json:"type"`
	ID      string       `json:"id,omitempty"`
	Code    string       `json:"code"`
	Message string       `json:"message"`
	Gate    *GateVerdict `json:"gate,omitempty"`
}

type Cancelled struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}
