// Package mockupstream is a fake OpenRouter used only by the test image
// (built with -tags mockupstream). It never opens a network connection. It
// checks that requests target the fixed endpoint with the fixed model, inspects
// submitted images, and answers with a deterministic JSON explanation that
// reports what it received so end-to-end tests can assert on it.
// MOCK_INVALID_ONCE makes the first reply fail the answer check (the retry
// succeeds); MOCK_INVALID_ALWAYS makes every reply fail. It also fakes the
// Decisions API used by the page check: the verdict follows MOCK_GATE_*
// markers in the page title or opening text.
//
// The production binary does not import this package.
package mockupstream

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// LogDir, when it exists, receives one JSON line per upstream call.
const LogDir = "/mocklog"

// Endpoint and model are duplicated here on purpose: the mock asserts the
// client's constants rather than trusting them.
const (
	wantURL      = "https://openrouter.ai/api/v1/chat/completions"
	decisionsURL = "https://openrouter.ai/api/alpha/decisions"
	jevModel     = "typesafe/jev-1.14"
)

// ImageReport summarises one submitted image.
type ImageReport struct {
	Label       string `json:"label"`
	Width       int    `json:"width"`
	Height      int    `json:"height"`
	MarkerPx    int    `json:"marker_px"`
	Bytes       int    `json:"bytes"`
	ContentType string `json:"content_type"`
}

// CallRecord is what the mock logs per call.
type CallRecord struct {
	Kind      string        `json:"kind"` // "explain" | "decision"
	Time      string        `json:"time"`
	URL       string        `json:"url"`
	Model     string        `json:"model"`
	AuthOK    bool          `json:"auth_ok"`
	SystemOK  bool          `json:"system_ok"`
	Target    string        `json:"target,omitempty"`
	Images    []ImageReport `json:"images,omitempty"`
	BodyBytes int           `json:"body_bytes"`
	PageTitle string        `json:"page_title,omitempty"`
	PageURL   string        `json:"page_url,omitempty"`
	Trail     string        `json:"trail,omitempty"`
	Earlier   string        `json:"earlier,omitempty"`
	Later     string        `json:"later,omitempty"`
	Before    string        `json:"before,omitempty"`
	After     string        `json:"after,omitempty"`
	Stream    bool          `json:"stream,omitempty"`
	SchemaOK  bool          `json:"schema_ok,omitempty"` // response_format asks for the strict answer schema
	Attempt   int           `json:"attempt,omitempty"`   // 2 for a retry after a failed check
	Retry     string        `json:"retry,omitempty"`     // the retry prompt, for a retry
	// Decision calls only.
	Excerpt string          `json:"excerpt,omitempty"`
	Signals json.RawMessage `json:"signals,omitempty"`
	Verdict string          `json:"verdict,omitempty"`
}

// tagged returns the body of the first <NAME boundary> block in s.
func tagged(s, name string) string {
	_, rest, ok := strings.Cut(s, "<"+name+" ")
	if !ok {
		return ""
	}
	_, body, ok := strings.Cut(rest, ">\n")
	if !ok {
		return ""
	}
	body, _, _ = strings.Cut(body, "\n</"+name+" ")
	return body
}

func (rec *CallRecord) readBlocks(s string) {
	set := func(dst *string, name string) {
		if v := tagged(s, name); v != "" {
			*dst = v
		}
	}
	set(&rec.Target, "TARGET")
	set(&rec.PageTitle, "PAGE_TITLE")
	set(&rec.PageURL, "PAGE_ADDRESS")
	set(&rec.Trail, "SECTION_PATH")
	set(&rec.Earlier, "EARLIER_ON_PAGE")
	set(&rec.Later, "LATER_ON_PAGE")
	set(&rec.Before, "CONTEXT_BEFORE")
	set(&rec.After, "CONTEXT_AFTER")
}

// Transport is the fake upstream.
type Transport struct {
	Key          string // expected bearer key
	JevKey       string // expected bearer key for the Decisions API
	SystemPrompt string
	Model        string // the model the container is configured to request
	mu           sync.Mutex
}

// IsMarker reports whether a pixel is the fixture's magenta marker colour
// (#ff00ff), with tolerance for resampling and JPEG.
func IsMarker(r, g, b uint32) bool {
	return r>>8 > 200 && g>>8 < 70 && b>>8 > 200
}

func countMarker(img image.Image) int {
	n := 0
	bnd := img.Bounds()
	for y := bnd.Min.Y; y < bnd.Max.Y; y++ {
		for x := bnd.Min.X; x < bnd.Max.X; x++ {
			r, g, b, _ := img.At(x, y).RGBA()
			if IsMarker(r, g, b) {
				n++
			}
		}
	}
	return n
}

func analyse(label, url string) ImageReport {
	rep := ImageReport{Label: label}
	head, data, ok := strings.Cut(url, ",")
	if !ok || !strings.HasPrefix(head, "data:") {
		return rep
	}
	rep.ContentType = strings.TrimSuffix(strings.TrimPrefix(head, "data:"), ";base64")
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return rep
	}
	rep.Bytes = len(raw)
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return rep
	}
	rep.Width, rep.Height = img.Bounds().Dx(), img.Bounds().Dy()
	rep.MarkerPx = countMarker(img)
	return rep
}

type part struct {
	Type     string `json:"type"`
	Text     string `json:"text"`
	ImageURL *struct {
		URL string `json:"url"`
	} `json:"image_url"`
}

type request struct {
	Model          string `json:"model"`
	Stream         bool   `json:"stream"`
	ResponseFormat *struct {
		Type       string `json:"type"`
		JSONSchema struct {
			Name   string          `json:"name"`
			Strict bool            `json:"strict"`
			Schema json.RawMessage `json:"schema"`
		} `json:"json_schema"`
	} `json:"response_format"`
	Provider *struct {
		RequireParameters bool `json:"require_parameters"`
	} `json:"provider"`
	Messages []struct {
		Role    string          `json:"role"`
		Content json.RawMessage `json:"content"`
	} `json:"messages"`
}

func reply(status int, body string) *http.Response {
	return &http.Response{
		StatusCode: status,
		Header:     http.Header{"Content-Type": {"application/json"}},
		Body:       io.NopCloser(strings.NewReader(body)),
	}
}

// RoundTrip answers without any network I/O.
func (t *Transport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.String() == decisionsURL {
		return t.decide(r)
	}
	body, _ := io.ReadAll(r.Body)
	rec := CallRecord{
		Kind:      "explain",
		Time:      time.Now().UTC().Format(time.RFC3339Nano),
		URL:       r.URL.String(),
		AuthOK:    r.Header.Get("Authorization") == "Bearer "+t.Key,
		BodyBytes: len(body),
	}
	var req request
	_ = json.Unmarshal(body, &req)
	rec.Model = req.Model
	rec.Stream = req.Stream
	if rf := req.ResponseFormat; rf != nil && req.Provider != nil && req.Provider.RequireParameters {
		rec.SchemaOK = rf.Type == "json_schema" && rf.JSONSchema.Strict && rf.JSONSchema.Name == "feynman_answer" && bytes.Contains(rf.JSONSchema.Schema, []byte(`"reading_on"`))
	}
	rec.Attempt = 1
	if len(req.Messages) == 4 {
		rec.Attempt = 2
		_ = json.Unmarshal(req.Messages[3].Content, &rec.Retry)
	}

	var labels []string
	for i, m := range req.Messages {
		var s string
		if json.Unmarshal(m.Content, &s) == nil {
			switch {
			case m.Role == "system":
				rec.SystemOK = s == t.SystemPrompt
			case i == 1:
				rec.readBlocks(s)
			}
			continue
		}
		var parts []part
		if json.Unmarshal(m.Content, &parts) != nil {
			continue
		}
		label := ""
		for _, p := range parts {
			switch {
			case p.Type == "text" && strings.HasPrefix(p.Text, "TARGET"):
				label = "target"
			case p.Type == "text" && strings.HasPrefix(p.Text, "CONTEXT"):
				label = "context"
			case p.Type == "text":
				rec.readBlocks(p.Text)
			case p.Type == "image_url" && p.ImageURL != nil:
				rec.Images = append(rec.Images, analyse(label, p.ImageURL.URL))
				labels = append(labels, label)
			}
		}
	}
	t.record(rec)

	if rec.URL != wantURL || rec.Model != t.Model || !rec.AuthOK || !rec.SystemOK || !rec.SchemaOK {
		return reply(400, `{"error":{"code":400,"message":"mock: request did not match the fixed contract"}}`), nil
	}

	switch {
	case strings.Contains(rec.Target, "MOCK_SLOW"):
		select {
		case <-r.Context().Done():
			return nil, r.Context().Err()
		case <-time.After(20 * time.Second):
		}
	case strings.Contains(rec.Target, "MOCK_402"):
		return reply(402, `{"error":{"code":402,"message":"Insufficient credits"}}`), nil
	case strings.Contains(rec.Target, "MOCK_401"):
		return reply(401, `{"error":{"code":401,"message":"User not found"}}`), nil
	}

	ans := map[string]any{"diagrams": []any{}}
	if len(rec.Images) > 0 {
		var b strings.Builder
		for _, im := range rec.Images {
			fmt.Fprintf(&b, "- [mock] %s image %dx%d marker_px=%d\n", im.Label, im.Width, im.Height, im.MarkerPx)
		}
		ans["core_idea"] = "Here the plotted total stays level across the selected stretch, so no net increase appears there."
		ans["explanation"] = b.String()
	} else {
		ans["core_idea"] = "**Start here:** the selected passage says something specific."
		ans["explanation"] = fmt.Sprintf("[mock] target=%q", rec.Target)
	}
	if strings.Contains(rec.Target, "MOCK_DIAGRAM") {
		ans["explanation"] = ans["explanation"].(string) + "\n\n" + mockTable
		ans["diagrams"] = json.RawMessage(mockDiagrams)
	}
	ans["reading_on"] = fmt.Sprintf("[mock] trail=%q earlier=%d later=%d", rec.Trail, len(rec.Earlier), len(rec.Later))
	if strings.Contains(rec.Target, "MOCK_INVALID_ALWAYS") || (strings.Contains(rec.Target, "MOCK_INVALID_ONCE") && rec.Attempt == 1) {
		ans["quiz"] = "a field the schema does not allow"
	}
	text := orderedJSON(ans, "core_idea", "explanation", "diagrams", "reading_on", "quiz")
	if req.Stream {
		return stream(r, text, rec.Target, t.Model), nil
	}
	out, _ := json.Marshal(map[string]any{
		"model": t.Model,
		"choices": []any{map[string]any{
			"finish_reason": "stop",
			"message":       map[string]any{"role": "assistant", "content": text},
		}},
	})
	return reply(200, string(out)), nil
}

type decisionRequest struct {
	Model string `json:"model"`
	State struct {
		Title   string          `json:"title"`
		Address string          `json:"address"`
		Signals json.RawMessage `json:"signals"`
		Excerpt string          `json:"opening_text"`
	} `json:"state"`
	Questions map[string]struct {
		Type     string            `json:"type"`
		Criteria map[string]string `json:"criteria"`
	} `json:"questions"`
}

// decide fakes one Decisions API call.
func (t *Transport) decide(r *http.Request) (*http.Response, error) {
	body, _ := io.ReadAll(r.Body)
	var req decisionRequest
	_ = json.Unmarshal(body, &req)
	rec := CallRecord{
		Kind:      "decision",
		Time:      time.Now().UTC().Format(time.RFC3339Nano),
		URL:       r.URL.String(),
		Model:     req.Model,
		AuthOK:    t.JevKey != "" && r.Header.Get("Authorization") == "Bearer "+t.JevKey,
		BodyBytes: len(body),
		PageTitle: req.State.Title,
		PageURL:   req.State.Address,
		Excerpt:   req.State.Excerpt,
		Signals:   req.State.Signals,
	}
	q := req.Questions["page_kind"]
	text := req.State.Title + "\n" + req.State.Excerpt
	choice, p := "article", 0.95
	switch {
	case strings.Contains(text, "MOCK_GATE_DOWN"):
		rec.Verdict = "http 503"
		t.record(rec)
		return reply(503, `{"error":{"code":503,"message":"mock: decision provider down"}}`), nil
	case strings.Contains(text, "MOCK_GATE_SHOP"):
		choice, p = "product_or_shop", 0.9
	case strings.Contains(text, "MOCK_GATE_FEED"):
		choice, p = "feed_or_social", 0.85
	case strings.Contains(text, "MOCK_GATE_UNSURE"):
		choice, p = "feed_or_social", 0.55
	}
	if !rec.AuthOK || req.Model != jevModel || q.Type != "choice" || q.Criteria[choice] == "" {
		rec.Verdict = "rejected"
		t.record(rec)
		return reply(400, `{"error":{"code":400,"message":"mock: decision request did not match the fixed contract"}}`), nil
	}
	rec.Verdict = fmt.Sprintf("%s %.2f", choice, p)
	t.record(rec)
	probs := map[string]float64{}
	for k := range q.Criteria {
		probs[k] = 0
	}
	probs[choice] = p
	out, _ := json.Marshal(map[string]any{
		"model":   jevModel + "-mock",
		"answers": map[string]any{"page_kind": map[string]any{"type": "choice", "choice": choice, "confidence": p, "probabilities": probs}},
		"usage":   map[string]any{"input_tokens": len(body) / 4, "output_tokens": 0, "cost": 0},
	})
	return reply(200, string(out)), nil
}

// stream answers as OpenRouter does with stream:true: a keep-alive comment,
// the text in small pieces, then [DONE]. MOCK_STREAM_SLOW spaces the pieces
// out so tests can watch a partial answer; MOCK_STREAM_ERROR fails half-way.
func stream(r *http.Request, text, target, model string) *http.Response {
	pr, pw := io.Pipe()
	gap := time.Duration(0)
	if strings.Contains(target, "MOCK_STREAM_SLOW") {
		gap = 120 * time.Millisecond
	}
	failHalfway := strings.Contains(target, "MOCK_STREAM_ERROR")
	go func() {
		w := func(line string) bool {
			if r.Context().Err() != nil {
				return false
			}
			_, err := pw.Write([]byte(line + "\n\n"))
			return err == nil
		}
		defer pw.Close()
		if !w(": OPENROUTER PROCESSING") {
			return
		}
		runes := []rune(text)
		const size = 24
		for i := 0; i < len(runes); i += size {
			if failHalfway && i >= len(runes)/2 {
				w(`data: {"error":{"code":502,"message":"mock: provider failed mid-stream"}}`)
				return
			}
			piece, _ := json.Marshal(string(runes[i:min(i+size, len(runes))]))
			if !w(`data: {"model":"` + model + `","choices":[{"delta":{"content":` + string(piece) + `},"finish_reason":null}]}`) {
				return
			}
			if gap > 0 {
				select {
				case <-r.Context().Done():
					return
				case <-time.After(gap):
				}
			}
		}
		w(`data: {"model":"` + model + `","choices":[{"delta":{"content":""},"finish_reason":"stop"}]}`)
		w("data: [DONE]")
	}()
	return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: pr}
}

func (t *Transport) record(rec CallRecord) {
	if st, err := os.Stat(LogDir); err != nil || !st.IsDir() {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	f, err := os.OpenFile(filepath.Join(LogDir, "calls.jsonl"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	b, _ := json.Marshal(rec)
	f.Write(append(b, '\n'))
}

// orderedJSON encodes the given keys of m in order, as a model following the
// schema writes them; missing keys are skipped.
func orderedJSON(m map[string]any, keys ...string) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	buf.WriteString("{")
	n := 0
	for _, k := range keys {
		v, ok := m[k]
		if !ok {
			continue
		}
		if n > 0 {
			buf.WriteString(",")
		}
		n++
		enc.Encode(k)
		buf.Truncate(buf.Len() - 1) // Encode adds a newline
		buf.WriteString(":")
		enc.Encode(v)
		buf.Truncate(buf.Len() - 1)
	}
	buf.WriteString("}")
	return buf.String()
}

// mockTable and mockDiagrams exercise the panel's table and diagram rendering.
const mockTable = "The total only rises in weeks with new sign-ups (see the diagrams below):\n\n" +
	"| Week | New | Total |\n|---|---:|---:|\n| 6 | 0 | 10 |\n| 7 | 0 | 10 |"

const mockDiagrams = `[` +
	`{"type":"flow","caption":"How a sign-up moves the total","direction":"down","nodes":[{"id":"s","label":"New sign-up"},{"id":"w","label":"Weekly count"},{"id":"t","label":"Running total"}],"edges":[{"from":"s","to":"w","label":"adds 1"},{"from":"w","to":"t","label":"accumulates"}]},` +
	`{"type":"line","caption":"Cumulative sign-ups (illustrative)","x":"week","y":"total","series":[{"name":"total","points":[[1,2],[3,6],[5,9],[6,10],[9,10],[11,14]]}],"marks":[],"spans":[{"from":6,"to":9,"label":"flat"}]}` +
	`]`
