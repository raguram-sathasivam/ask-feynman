package host

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"askfeynman/internal/gate"
	"askfeynman/internal/nativemsg"
	"askfeynman/internal/openrouter"
	"askfeynman/internal/protocol"
)

type fakeExplainer struct {
	calls  int32
	block  chan struct{} // when non-nil, Explain waits for ctx or this channel
	err    error
	pieces []string // streamed before the answer, with gap between each
	gap    time.Duration
	retry  string // when set, a retry with these problems is reported after the pieces
}

func (f *fakeExplainer) CredentialsPresent() bool { return true }
func (f *fakeExplainer) Model() string            { return "vendor/configured-model" }

func (f *fakeExplainer) Explain(ctx context.Context, sel *protocol.Selection, h openrouter.Hooks) (*openrouter.Answer, error) {
	atomic.AddInt32(&f.calls, 1)
	if f.pieces != nil {
		for _, p := range f.pieces {
			h.Delta(p)
			time.Sleep(f.gap)
		}
		attempts := []openrouter.Attempt{{Valid: true}}
		if f.retry != "" {
			h.Retry(f.retry)
			h.Delta("second try")
			attempts = []openrouter.Attempt{{Error: f.retry}, {Valid: true}}
			return &openrouter.Answer{Text: "second try", JSON: []byte(`{"core_idea":"second try"}`), Model: openrouter.DefaultModel, Attempts: attempts}, nil
		}
		return &openrouter.Answer{Text: strings.Join(f.pieces, ""), Model: openrouter.DefaultModel, Attempts: attempts}, nil
	}
	if f.block != nil {
		select {
		case <-ctx.Done():
			return nil, context.Canceled
		case <-f.block:
		}
	}
	if f.err != nil {
		return nil, f.err
	}
	return &openrouter.Answer{Text: "explained: " + sel.Text.Target, JSON: []byte(`{"core_idea":"explained"}`), Model: openrouter.DefaultModel, Attempts: []openrouter.Attempt{{Valid: true}}}, nil
}

// fakeCheck answers the page check with a fixed verdict.
type fakeCheck struct {
	calls int32
	v     gate.Verdict
	got   *protocol.GateInput
	page  *protocol.PageContext
}

func (f *fakeCheck) KeyPresent() bool { return true }

func (f *fakeCheck) Decide(_ context.Context, in *protocol.GateInput, page *protocol.PageContext) gate.Verdict {
	atomic.AddInt32(&f.calls, 1)
	f.got, f.page = in, page
	return f.v
}

func allowAll() *fakeCheck {
	return &fakeCheck{v: gate.Verdict{GateVerdict: protocol.GateVerdict{Kind: "article", Probability: 0.95, By: "model"}}}
}

type harness struct {
	t     *testing.T
	inW   *io.PipeWriter
	outR  *io.PipeReader
	done  chan error
	msgs  chan map[string]any
	close sync.Once
}

func start(t *testing.T, exp Explainer) *harness { return startWith(t, exp, allowAll()) }

func startWith(t *testing.T, exp Explainer, check PageCheck) *harness {
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	h := &harness{t: t, inW: inW, outR: outR, done: make(chan error, 1), msgs: make(chan map[string]any, 32)}
	go func() {
		h.done <- Serve(inR, outW, exp, check, "test", log.New(io.Discard, "", 0))
		outW.Close()
	}()
	go func() {
		for {
			b, err := nativemsg.ReadFrame(outR, nativemsg.MaxOutgoing)
			if err != nil {
				close(h.msgs)
				return
			}
			var m map[string]any
			if err := json.Unmarshal(b, &m); err != nil {
				t.Errorf("host wrote non-JSON frame: %q", b)
			}
			h.msgs <- m
		}
	}()
	return h
}

func (h *harness) sendRaw(b []byte) {
	h.t.Helper()
	if err := nativemsg.WriteFrame(h.inW, b); err != nil {
		h.t.Fatal(err)
	}
}

func (h *harness) send(s string) { h.sendRaw([]byte(s)) }

func (h *harness) next() map[string]any {
	h.t.Helper()
	select {
	case m, ok := <-h.msgs:
		if !ok {
			h.t.Fatal("host closed output")
		}
		return m
	case <-time.After(3 * time.Second):
		h.t.Fatal("timed out waiting for host message")
	}
	return nil
}

func (h *harness) eof() error {
	h.close.Do(func() { h.inW.Close() })
	select {
	case err := <-h.done:
		return err
	case <-time.After(3 * time.Second):
		h.t.Fatal("Serve did not return after EOF")
	}
	return nil
}

func explainMsg(id, target string) string {
	b, _ := json.Marshal(map[string]any{"type": "explain", "id": id, "selection": map[string]any{
		"kind": "text", "text": map[string]any{"target": target, "format": "prose"}}})
	return string(b)
}

func TestStatusAndExplain(t *testing.T) {
	exp := &fakeExplainer{}
	h := start(t, exp)
	h.send(`{"type":"status","id":"s1"}`)
	m := h.next()
	if m["type"] != "status" || m["model"] != "vendor/configured-model" || m["credentials"] != "present" || m["gate"] != "present" {
		t.Fatalf("status: %v", m)
	}
	h.send(explainMsg("r1", "a sentence"))
	m = h.next()
	if m["type"] != "result" || m["id"] != "r1" || m["text"] != "explained: a sentence" || m["attempts"] != 1.0 {
		t.Fatalf("result: %v", m)
	}
	if js, _ := m["json"].(map[string]any); js["core_idea"] != "explained" {
		t.Fatalf("result must carry the validated JSON: %v", m["json"])
	}
	if exp.calls != 1 {
		t.Fatalf("status must not call upstream; calls=%d", exp.calls)
	}
	if err := h.eof(); err != nil {
		t.Fatal(err)
	}
}

func TestMalformedInputsKeepSessionAlive(t *testing.T) {
	exp := &fakeExplainer{}
	h := start(t, exp)
	for _, bad := range []string{`nope`, `{"type":"explain","id":"x1"}`, `{"type":"shell","id":"x2","cmd":"ls"}`, `[1,2]`} {
		h.send(bad)
		m := h.next()
		if m["type"] != "error" || m["code"] != "invalid_request" {
			t.Fatalf("%s -> %v", bad, m)
		}
	}
	h.send(`{"type":"explain","id":"x1"}`)
	if m := h.next(); m["id"] != "x1" {
		t.Fatalf("error should carry recoverable id: %v", m)
	}
	h.send(`{"type":"status","id":"ok"}`)
	if m := h.next(); m["type"] != "status" {
		t.Fatalf("session should survive bad input: %v", m)
	}
	if exp.calls != 0 {
		t.Fatal("upstream called for invalid input")
	}
	h.eof()
}

func TestOversizedFrameEndsSession(t *testing.T) {
	h := start(t, &fakeExplainer{})
	var hdr [4]byte
	binary.LittleEndian.PutUint32(hdr[:], nativemsg.MaxIncoming+1)
	go h.inW.Write(hdr[:])
	m := h.next()
	if m["code"] != "message_too_large" {
		t.Fatalf("got %v", m)
	}
	select {
	case err := <-h.done:
		if err == nil {
			t.Fatal("want error")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("session should end on oversized frame")
	}
}

func TestCancelInFlight(t *testing.T) {
	exp := &fakeExplainer{block: make(chan struct{})}
	h := start(t, exp)
	h.send(explainMsg("slow", "x"))
	time.Sleep(30 * time.Millisecond)
	h.send(`{"type":"cancel","id":"slow"}`)
	m := h.next()
	if m["type"] != "cancelled" || m["id"] != "slow" {
		t.Fatalf("got %v", m)
	}
	h.send(`{"type":"cancel","id":"unknown"}`)
	if m := h.next(); m["type"] != "cancelled" {
		t.Fatalf("cancel of unknown id should be acknowledged: %v", m)
	}
	h.eof()
}

func TestDuplicateAndBusy(t *testing.T) {
	exp := &fakeExplainer{block: make(chan struct{})}
	h := start(t, exp)
	h.send(explainMsg("d", "x"))
	h.send(explainMsg("d", "x"))
	if m := h.next(); m["code"] != "duplicate_request" {
		t.Fatalf("got %v", m)
	}
	h.send(explainMsg("e", "x"))
	h.send(explainMsg("f", "x"))
	h.send(explainMsg("g", "x"))
	if m := h.next(); m["code"] != "busy" || m["id"] != "g" {
		t.Fatalf("got %v", m)
	}
	close(exp.block)
	got := map[string]bool{}
	for range 3 {
		got[h.next()["id"].(string)] = true
	}
	if !got["d"] || !got["e"] || !got["f"] || exp.calls != 3 {
		t.Fatalf("results %v calls %d", got, exp.calls)
	}
	h.eof()
}

func TestDisconnectCancelsInFlight(t *testing.T) {
	exp := &fakeExplainer{block: make(chan struct{})}
	h := start(t, exp)
	h.send(explainMsg("p", "x"))
	time.Sleep(30 * time.Millisecond)
	if err := h.eof(); err != nil {
		t.Fatal(err)
	}
}

func TestUpstreamErrorIsTyped(t *testing.T) {
	exp := &fakeExplainer{err: &openrouter.Error{Code: protocol.CodeInsufficientCredit, Message: "no credits"}}
	h := start(t, exp)
	h.send(explainMsg("c", "x"))
	m := h.next()
	if m["type"] != "error" || m["code"] != "insufficient_credits" || m["id"] != "c" {
		t.Fatalf("got %v", m)
	}
	h.eof()
}

func TestAnswerTooLargeForChromeBecomesError(t *testing.T) {
	big := strings.Repeat("a", nativemsg.MaxOutgoing)
	exp := &bigExplainer{text: big}
	h := start(t, exp)
	h.send(explainMsg("big", "x"))
	if m := h.next(); m["type"] != "error" {
		t.Fatalf("got %v", m["type"])
	}
	h.eof()
}

type bigExplainer struct{ text string }

func (b *bigExplainer) CredentialsPresent() bool { return true }
func (b *bigExplainer) Model() string            { return "vendor/configured-model" }
func (b *bigExplainer) Explain(context.Context, *protocol.Selection, openrouter.Hooks) (*openrouter.Answer, error) {
	return &openrouter.Answer{Text: b.text}, nil
}

func gatedMsg(id, target string) string {
	b, _ := json.Marshal(map[string]any{"type": "explain", "id": id, "selection": map[string]any{
		"kind": "text", "text": map[string]any{"target": target, "format": "prose"},
		"page": map[string]any{"title": "Shop", "url": "https://shop.example/item"},
		"gate": map[string]any{"rules": "unsure", "excerpt": "Buy now", "signals": map[string]any{"words": 40, "prices": 3, "link_density": 0.4}}}})
	return string(b)
}

func TestConfidentNonArticleIsRefusedWithoutExplaining(t *testing.T) {
	exp := &fakeExplainer{}
	check := &fakeCheck{v: gate.Verdict{GateVerdict: protocol.GateVerdict{Kind: "product_or_shop", Probability: 0.86, By: "model"}, Blocked: true}}
	h := startWith(t, exp, check)
	h.send(gatedMsg("g1", "price"))
	m := h.next()
	g, _ := m["gate"].(map[string]any)
	if m["type"] != "error" || m["code"] != protocol.CodeNotArticle || g["kind"] != "product_or_shop" || g["by"] != "model" {
		t.Fatalf("want not_an_article with verdict, got %v", m)
	}
	if !strings.Contains(m["message"].(string), "86%") {
		t.Fatalf("message should give the certainty: %q", m["message"])
	}
	if exp.calls != 0 {
		t.Fatalf("a refused page must not be explained; calls=%d", exp.calls)
	}
	if check.got == nil || check.got.Excerpt != "Buy now" || check.page == nil || check.page.URL != "https://shop.example/item" {
		t.Fatalf("page check did not receive the page: %+v %+v", check.got, check.page)
	}
	h.eof()
}

func TestAllowedPageCarriesVerdictAndUngatedSkipsCheck(t *testing.T) {
	exp := &fakeExplainer{}
	check := &fakeCheck{v: gate.Verdict{GateVerdict: protocol.GateVerdict{Kind: "feed_or_social", Probability: 0.55, By: "model"}}}
	h := startWith(t, exp, check)
	h.send(gatedMsg("g2", "a sentence"))
	m := h.next()
	g, _ := m["gate"].(map[string]any)
	if m["type"] != "result" || g["kind"] != "feed_or_social" || g["probability"] != 0.55 {
		t.Fatalf("an unsure verdict must be explained and reported: %v", m)
	}
	h.send(explainMsg("g3", "no gate"))
	m = h.next()
	if m["type"] != "result" || m["gate"] != nil || check.calls != 1 || exp.calls != 2 {
		t.Fatalf("ungated request: %v checks=%d explains=%d", m, check.calls, exp.calls)
	}
	h.eof()
}

func TestAnswerStreamsAsBatchedDeltasThenResult(t *testing.T) {
	// 20 pieces 10ms apart: batching at DeltaInterval must merge them.
	var pieces []string
	for i := 0; i < 20; i++ {
		pieces = append(pieces, fmt.Sprintf("w%d ", i))
	}
	exp := &fakeExplainer{pieces: pieces, gap: 10 * time.Millisecond}
	h := start(t, exp)
	h.send(explainMsg("st", "x"))
	var got strings.Builder
	deltas := 0
	for {
		m := h.next()
		if m["id"] != "st" {
			t.Fatalf("frame for another request: %v", m)
		}
		if m["type"] == "delta" {
			deltas++
			got.WriteString(m["text"].(string))
			continue
		}
		if m["type"] != "result" || m["text"] != strings.Join(pieces, "") {
			t.Fatalf("final: %v", m)
		}
		break
	}
	if deltas < 2 || deltas > 6 {
		t.Fatalf("want a few batched deltas, got %d", deltas)
	}
	if !strings.HasPrefix(strings.Join(pieces, ""), got.String()) || got.Len() == 0 {
		t.Fatalf("deltas must be a prefix of the answer: %q", got.String())
	}
	h.eof()
}

func TestRetryVoidsStreamedTextAndReachesTheExtension(t *testing.T) {
	exp := &fakeExplainer{pieces: []string{"not json "}, gap: 0, retry: "$: not valid JSON"}
	h := start(t, exp)
	h.send(explainMsg("rt", "x"))
	var types []string
	var after strings.Builder
	retried := false
	for {
		m := h.next()
		types = append(types, m["type"].(string))
		switch m["type"] {
		case "retry":
			if m["problems"] != "$: not valid JSON" || m["id"] != "rt" {
				t.Fatalf("retry frame: %v", m)
			}
			retried = true
			continue
		case "delta":
			if retried {
				after.WriteString(m["text"].(string))
			}
			continue
		}
		if m["type"] != "result" || m["text"] != "second try" || m["attempts"] != 2.0 {
			t.Fatalf("final: %v", m)
		}
		break
	}
	// Text buffered before the retry is never sent after it.
	if !retried || strings.Contains(after.String(), "not json") {
		t.Fatalf("frames %v, after retry %q", types, after.String())
	}
	h.eof()
}

func TestInvalidReplyIsAnError(t *testing.T) {
	h := start(t, &fakeExplainer{err: &openrouter.Error{Code: protocol.CodeInvalidReply, Message: "did not follow the format"}})
	h.send(explainMsg("iv", "x"))
	if m := h.next(); m["type"] != "error" || m["code"] != protocol.CodeInvalidReply {
		t.Fatalf("got %v", m)
	}
	h.eof()
}
