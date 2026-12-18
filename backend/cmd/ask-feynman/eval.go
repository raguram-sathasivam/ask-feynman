package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"time"

	"askfeynman/internal/openrouter"
	"askfeynman/internal/protocol"
)

// evalTask is one entry of the task set: a selection exactly as the
// extension would send it.
type evalTask struct {
	ID        string          `json:"id"`
	Selection json.RawMessage `json:"selection"`
}

// evalRun is one task answered by one model, written as one JSON line.
type evalRun struct {
	Task        string               `json:"task"`
	Model       string               `json:"model"`    // requested
	Reported    string               `json:"reported"` // as OpenRouter reported it
	OK          bool                 `json:"ok"`       // a reply passed the answer check
	Code        string               `json:"code,omitempty"`
	Message     string               `json:"message,omitempty"`
	FirstTextMS int64                `json:"first_text_ms"` // until the first readable text, from the start
	TotalMS     int64                `json:"total_ms"`      // until the final answer or error, retries included
	Attempts    []openrouter.Attempt `json:"attempts"`
	Answer      json.RawMessage      `json:"answer,omitempty"`
}

type modelList []string

func (m *modelList) String() string     { return fmt.Sprint(*m) }
func (m *modelList) Set(v string) error { *m = append(*m, v); return nil }

// runEval answers every task with every model, one at a time so latencies
// do not disturb each other. Tasks arrive as a JSON array on in; results
// leave as JSON lines on out. The page check is never run.
//
//	ask-feynman eval -model vendor/a -model vendor/b < tasks.json > runs.jsonl
func runEval(args []string, in io.Reader, out io.Writer, logger *log.Logger) error {
	fs := flag.NewFlagSet("eval", flag.ContinueOnError)
	var models modelList
	fs.Var(&models, "model", "OpenRouter model id to evaluate (repeat for several)")
	timeout := fs.Duration("timeout", 4*time.Minute, "limit per task, retry included")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if len(models) == 0 {
		return errors.New("give at least one -model")
	}
	for _, m := range models {
		if got, problem := openrouter.ModelFromEnv(func(string) string { return m }); problem != "" || got != m {
			return fmt.Errorf("%q is not an OpenRouter model id", m)
		}
	}
	var tasks []evalTask
	if err := json.NewDecoder(io.LimitReader(in, 64<<20)).Decode(&tasks); err != nil {
		return fmt.Errorf("reading tasks: %w", err)
	}
	sels := make([]*protocol.Selection, len(tasks))
	for i, t := range tasks {
		// Decode through the extension's message format, so every task obeys
		// the same limits as a real selection.
		raw, _ := json.Marshal(map[string]any{"type": protocol.TypeExplain, "id": "eval", "selection": t.Selection})
		req, err := protocol.Decode(raw)
		if err != nil {
			return fmt.Errorf("task %s: %w", t.ID, err)
		}
		req.Selection.Gate = nil
		sels[i] = req.Selection
	}

	w := bufio.NewWriter(out)
	defer w.Flush()
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	for _, model := range models {
		client := openrouter.New(transport(), openrouter.FileKey(openrouter.SecretPath), model)
		if !client.CredentialsPresent() {
			return errors.New("no OpenRouter key is mounted in this container")
		}
		for i, t := range tasks {
			run := evalOne(client, t.ID, sels[i], *timeout)
			logger.Printf("eval %-40s %-28s ok=%-5t attempts=%d first=%5dms total=%6dms %s",
				model, t.ID, run.OK, len(run.Attempts), run.FirstTextMS, run.TotalMS, run.Code)
			if err := enc.Encode(run); err != nil {
				return err
			}
			w.Flush()
		}
	}
	return nil
}

func evalOne(client *openrouter.Client, id string, sel *protocol.Selection, timeout time.Duration) evalRun {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	run := evalRun{Task: id, Model: client.Model(), FirstTextMS: -1}
	began := time.Now()
	ans, err := client.Explain(ctx, sel, openrouter.Hooks{Delta: func(string) {
		if run.FirstTextMS < 0 {
			run.FirstTextMS = time.Since(began).Milliseconds()
		}
	}})
	run.TotalMS = time.Since(began).Milliseconds()
	if ans != nil {
		run.Reported, run.Attempts, run.Answer = ans.Model, ans.Attempts, ans.JSON
	}
	var e *openrouter.Error
	switch {
	case err == nil:
		run.OK = true
	case errors.As(err, &e):
		run.Code, run.Message = e.Code, e.Message
	case errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled):
		run.Code, run.Message = protocol.CodeUpstreamTimeout, "the task ran out of time"
	default:
		run.Code, run.Message = protocol.CodeInternal, err.Error()
	}
	return run
}
