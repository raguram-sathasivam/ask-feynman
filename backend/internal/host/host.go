// Package host runs one Native Messaging session: it reads framed requests
// from Chrome (via the launcher and docker exec), dispatches them, and writes
// framed responses. Stdout carries protocol frames only.
package host

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"strings"
	"sync"
	"time"

	"askfeynman/internal/gate"
	"askfeynman/internal/nativemsg"
	"askfeynman/internal/openrouter"
	"askfeynman/internal/protocol"
)

// MaxInFlight bounds concurrent explanations per session.
const MaxInFlight = 3

// DeltaInterval is the least time between two delta messages for one
// request: pieces that arrive sooner are sent together.
const DeltaInterval = 80 * time.Millisecond

// Explainer is the upstream; openrouter.Client implements it. The hooks
// receive each new piece of the answer as it is written, and a retry.
type Explainer interface {
	Explain(ctx context.Context, sel *protocol.Selection, h openrouter.Hooks) (*openrouter.Answer, error)
	CredentialsPresent() bool
	Model() string // the configured model, reported in status
}

// PageCheck decides whether a page is worth explaining; gate.Checker implements it.
type PageCheck interface {
	Decide(ctx context.Context, in *protocol.GateInput, page *protocol.PageContext) gate.Verdict
	KeyPresent() bool
}

type session struct {
	out     io.Writer
	exp     Explainer
	check   PageCheck
	version string
	log     *log.Logger

	wmu sync.Mutex

	mu       sync.Mutex
	inflight map[string]context.CancelFunc
	wg       sync.WaitGroup
}

// Serve processes messages until in reaches EOF or an unrecoverable framing
// error occurs. On return every in-flight request has been cancelled.
func Serve(in io.Reader, out io.Writer, exp Explainer, check PageCheck, version string, logger *log.Logger) error {
	s := &session{out: out, exp: exp, check: check, version: version, log: logger, inflight: map[string]context.CancelFunc{}}
	ctx, cancelAll := context.WithCancel(context.Background())
	defer func() {
		cancelAll()
		done := make(chan struct{})
		go func() { s.wg.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
		}
	}()

	for {
		raw, err := nativemsg.ReadFrame(in, nativemsg.MaxIncoming)
		switch {
		case err == nil:
		case errors.Is(err, io.EOF):
			return nil // Chrome closed the port
		case errors.Is(err, nativemsg.ErrTooLarge):
			s.send(protocol.Error{Type: protocol.TypeError, Code: protocol.CodeMessageTooLarge, Message: "The selection is too large to send."})
			return err
		case errors.Is(err, nativemsg.ErrEmpty):
			s.send(protocol.Error{Type: protocol.TypeError, Code: protocol.CodeInvalidRequest, Message: "Empty message."})
			continue
		default:
			return err // truncated frame or broken pipe: the stream is unusable
		}

		req, err := protocol.Decode(raw)
		if err != nil {
			var de *protocol.DecodeError
			id := ""
			if errors.As(err, &de) {
				id = de.ID
			}
			s.log.Printf("rejected request: %v", err)
			s.send(protocol.Error{Type: protocol.TypeError, ID: id, Code: protocol.CodeInvalidRequest, Message: "The extension sent a request the backend does not accept."})
			continue
		}
		s.handle(ctx, req)
	}
}

func (s *session) handle(ctx context.Context, req *protocol.Request) {
	switch req.Type {
	case protocol.TypeStatus:
		creds := "missing"
		if s.exp.CredentialsPresent() {
			creds = "present"
		}
		gateKey := "missing"
		if s.check.KeyPresent() {
			gateKey = "present"
		}
		s.send(protocol.Status{Type: protocol.TypeStatus, ID: req.ID, Ready: creds == "present", Model: s.exp.Model(), Credentials: creds, Gate: gateKey, Version: s.version})
	case protocol.TypeCancel:
		s.mu.Lock()
		cancel, ok := s.inflight[req.ID]
		s.mu.Unlock()
		if ok {
			cancel() // the worker reports "cancelled"
		} else {
			s.send(protocol.Cancelled{Type: protocol.TypeCancelled, ID: req.ID})
		}
	case protocol.TypeExplain:
		s.mu.Lock()
		if _, dup := s.inflight[req.ID]; dup {
			s.mu.Unlock()
			s.send(protocol.Error{Type: protocol.TypeError, ID: req.ID, Code: protocol.CodeDuplicateRequest, Message: "This request is already being answered."})
			return
		}
		if len(s.inflight) >= MaxInFlight {
			s.mu.Unlock()
			s.send(protocol.Error{Type: protocol.TypeError, ID: req.ID, Code: protocol.CodeBusy, Message: "Too many explanations are running at once."})
			return
		}
		rctx, cancel := context.WithCancel(ctx)
		s.inflight[req.ID] = cancel
		s.wg.Add(1)
		s.mu.Unlock()
		go s.explain(rctx, cancel, req)
	}
}

func (s *session) explain(ctx context.Context, cancel context.CancelFunc, req *protocol.Request) {
	defer s.wg.Done()
	defer func() {
		cancel()
		s.mu.Lock()
		delete(s.inflight, req.ID)
		s.mu.Unlock()
	}()

	var verdict *protocol.GateVerdict
	if g := req.Selection.Gate; g != nil {
		v := s.check.Decide(ctx, g, req.Selection.Page)
		if ctx.Err() != nil {
			s.send(protocol.Cancelled{Type: protocol.TypeCancelled, ID: req.ID})
			return
		}
		// Only the verdict is logged, never the page or its address.
		s.log.Printf("request %s page check: %s %.2f by %s blocked=%t %s", req.ID, v.Kind, v.Probability, v.By, v.Blocked, v.Why)
		verdict = &v.GateVerdict
		if v.Blocked {
			s.send(protocol.Error{Type: protocol.TypeError, ID: req.ID, Code: protocol.CodeNotArticle, Message: notArticleMessage(v), Gate: verdict})
			return
		}
	}

	stream := &deltas{s: s, ctx: ctx, id: req.ID}
	ans, err := s.exp.Explain(ctx, req.Selection, openrouter.Hooks{Delta: stream.add, Retry: stream.retry})
	if ctx.Err() != nil || errors.Is(err, context.Canceled) {
		s.send(protocol.Cancelled{Type: protocol.TypeCancelled, ID: req.ID})
		return
	}
	if err != nil {
		var e *openrouter.Error
		if !errors.As(err, &e) {
			e = &openrouter.Error{Code: protocol.CodeInternal, Message: "The backend hit an unexpected problem."}
		}
		s.log.Printf("request %s failed: %s%s", req.ID, e.Code, attemptsNote(ans))
		s.send(protocol.Error{Type: protocol.TypeError, ID: req.ID, Code: e.Code, Message: e.Message})
		return
	}
	if len(ans.Attempts) > 1 {
		s.log.Printf("request %s valid after a retry%s", req.ID, attemptsNote(ans))
	}
	s.send(protocol.Result{Type: protocol.TypeResult, ID: req.ID, Text: ans.Text, JSON: ans.JSON, Attempts: len(ans.Attempts), Model: ans.Model, Gate: verdict})
}

// attemptsNote names the validator's problems for the log. They describe
// the reply's structure (paths, counts, limits), not the page.
func attemptsNote(ans *openrouter.Answer) string {
	if ans == nil {
		return ""
	}
	var b strings.Builder
	for i, a := range ans.Attempts {
		if !a.Valid {
			fmt.Fprintf(&b, "; attempt %d invalid: %.300s", i+1, a.Error)
		}
	}
	return b.String()
}

// deltas forwards pieces of an answer, batched to at most one message per
// DeltaInterval. Text still buffered when the answer ends needs no flush:
// the result carries the whole answer.
type deltas struct {
	s    *session
	ctx  context.Context
	id   string
	buf  strings.Builder
	last time.Time
}

// retry drops text not yet sent and tells the extension to start over.
func (d *deltas) retry(problems string) {
	if d.ctx.Err() != nil {
		return
	}
	d.buf.Reset()
	d.last = time.Time{}
	d.s.send(protocol.Retry{Type: protocol.TypeRetry, ID: d.id, Problems: problems})
}

func (d *deltas) add(piece string) {
	if d.ctx.Err() != nil {
		return
	}
	d.buf.WriteString(piece)
	if time.Since(d.last) >= DeltaInterval {
		d.s.send(protocol.Delta{Type: protocol.TypeDelta, ID: d.id, Text: d.buf.String()})
		d.buf.Reset()
		d.last = time.Now()
	}
}

var kindNames = map[string]string{
	protocol.KindShop:  "a shop or product page",
	protocol.KindFeed:  "a feed or social media page",
	protocol.KindOther: "something other than an article",
}

func notArticleMessage(v gate.Verdict) string {
	what := kindNames[v.Kind]
	if what == "" {
		what = kindNames[protocol.KindOther]
	}
	if v.By == "model" {
		return fmt.Sprintf("This page looks like %s (%.0f%% sure), so nothing was sent for explanation.", what, v.Probability*100)
	}
	return fmt.Sprintf("By the page rules this looks like %s, so nothing was sent for explanation.", what)
}

func (s *session) send(v any) {
	b, err := json.Marshal(v)
	if err == nil && len(b) > nativemsg.MaxOutgoing {
		err = nativemsg.ErrTooLarge
	}
	if err != nil {
		s.log.Printf("cannot encode response: %v", err)
		b, _ = json.Marshal(protocol.Error{Type: protocol.TypeError, Code: protocol.CodeInternal, Message: "The answer could not be delivered."})
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	if err := nativemsg.WriteFrame(s.out, b); err != nil {
		s.log.Printf("write failed: %v", err)
	}
}
