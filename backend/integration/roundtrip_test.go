//go:build integration

// Package integration drives real Native Messaging frames through the
// production launcher binary, `docker exec`, and the containerised backend
// built with the mock upstream (network_mode: none, fake key).
//
//	cd backend && go test -tags integration -count=1 ./integration/
package integration

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"askfeynman/internal/nativemsg"
)

const container = "ask-feynman-it"

var (
	root     string // repo root
	testDir  string
	launcher string // installed launcher binary
	docker   string
)

func run(t testing.TB, env []string, name string, args ...string) string {
	cmd := exec.Command(name, args...)
	cmd.Env = append(os.Environ(), env...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%s %v: %v\n%s", name, args, err, out)
	}
	return string(out)
}

func TestMain(m *testing.M) {
	wd, _ := os.Getwd()
	root = filepath.Dir(filepath.Dir(wd))
	var err error
	if docker, err = exec.LookPath("docker"); err != nil {
		fmt.Println("SKIP: docker CLI not found")
		os.Exit(0)
	}
	if exec.Command(docker, "info").Run() != nil {
		fmt.Println("SKIP: Docker is not running")
		os.Exit(0)
	}
	testDir, _ = os.MkdirTemp("", "af-it-")
	os.MkdirAll(filepath.Join(testDir, "mocklog"), 0o777)
	os.Chmod(filepath.Join(testDir, "mocklog"), 0o777)
	os.MkdirAll(filepath.Join(testDir, "bin"), 0o755)
	os.MkdirAll(filepath.Join(testDir, "docker-config"), 0o700)
	os.WriteFile(filepath.Join(testDir, "docker-config", "config.json"), []byte("{}"), 0o600)

	compose := func(args ...string) error {
		cmd := exec.Command(docker, append([]string{"compose", "-p", "ask-feynman-it", "--env-file", os.DevNull, "-f", filepath.Join(root, "compose.test.yaml")}, args...)...)
		cmd.Env = append(os.Environ(), "AF_TEST_DIR="+testDir, "AF_TEST_CONTAINER="+container, "AF_FAKE_OPENROUTER_KEY=sk-or-v1-FAKE-INTEGRATION", "AF_FAKE_JEV_KEY=sk-or-v1-FAKE-JEV-INTEGRATION")
		cmd.Stdout, cmd.Stderr = os.Stderr, os.Stderr
		return cmd.Run()
	}
	if err := compose("up", "-d", "--build", "--wait"); err != nil {
		fmt.Println("compose up failed:", err)
		os.Exit(1)
	}

	// Build the production launcher for this Mac and install it with a config
	// that points at the test container.
	launcher = filepath.Join(testDir, "bin", "ask-feynman-host")
	b := exec.Command("go", "build", "-o", launcher, "./cmd/ask-feynman-host")
	b.Dir = filepath.Dir(wd)
	b.Env = append(os.Environ(), "CGO_ENABLED=0")
	if out, err := b.CombinedOutput(); err != nil {
		fmt.Printf("launcher build failed: %v\n%s", err, out)
		os.Exit(1)
	}
	host, _ := exec.Command(docker, "context", "inspect", "--format", "{{.Endpoints.docker.Host}}").Output()
	writeConfig(launcher, container, strings.TrimSpace(string(host)))

	code := m.Run()
	if os.Getenv("AF_KEEP") == "" {
		compose("down", "--remove-orphans")
		os.RemoveAll(testDir)
	}
	os.Exit(code)
}

func writeConfig(bin, name, host string) {
	cfg, _ := json.Marshal(map[string]string{
		"docker": docker, "docker_host": host, "docker_config": filepath.Join(testDir, "docker-config"),
		"container": name, "home": os.Getenv("HOME"), "project_dir": root,
	})
	os.WriteFile(filepath.Join(filepath.Dir(bin), "launcher.json"), cfg, 0o644)
}

// session starts the launcher the way Chrome does from Finder: minimal PATH,
// the caller origin as argument, pipes for stdin/stdout.
type session struct {
	t    *testing.T
	cmd  *exec.Cmd
	in   io.WriteCloser
	out  io.Reader
	errb *bytes.Buffer
	// Text of the delta frames recv skipped, per request id.
	deltas map[string]*strings.Builder
}

func start(t *testing.T, bin string) *session {
	cmd := exec.Command(bin, "chrome-extension://jnfhlcdlplodkbklpgdolciljcbldine/")
	cmd.Env = []string{"HOME=" + os.Getenv("HOME"), "PATH=/usr/bin:/bin:/usr/sbin:/sbin", "TMPDIR=/tmp"}
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	var errb bytes.Buffer
	cmd.Stderr = &errb
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	s := &session{t: t, cmd: cmd, in: in, out: out, errb: &errb}
	t.Cleanup(func() { in.Close(); cmd.Process.Kill(); cmd.Wait() })
	return s
}

func (s *session) send(v any) {
	b, _ := json.Marshal(v)
	if err := nativemsg.WriteFrame(s.in, b); err != nil {
		s.t.Fatal(err)
	}
}

// recv returns the next frame that is not a delta; deltas are collected in s.deltas.
func (s *session) recv() map[string]any {
	s.t.Helper()
	for {
		m := s.frame()
		if m["type"] != "delta" {
			return m
		}
		id, _ := m["id"].(string)
		if s.deltas == nil {
			s.deltas = map[string]*strings.Builder{}
		}
		if s.deltas[id] == nil {
			s.deltas[id] = &strings.Builder{}
		}
		text, _ := m["text"].(string)
		s.deltas[id].WriteString(text)
	}
}

func (s *session) frame() map[string]any {
	s.t.Helper()
	type res struct {
		b   []byte
		err error
	}
	ch := make(chan res, 1)
	go func() { b, err := nativemsg.ReadFrame(s.out, nativemsg.MaxOutgoing); ch <- res{b, err} }()
	select {
	case r := <-ch:
		if r.err != nil {
			s.t.Fatalf("read frame: %v (stderr: %s)", r.err, s.errb)
		}
		var m map[string]any
		if err := json.Unmarshal(r.b, &m); err != nil {
			s.t.Fatalf("stdout carried a non-JSON frame %q: protocol stdout must stay clean", r.b)
		}
		return m
	case <-time.After(20 * time.Second):
		s.t.Fatalf("timeout (stderr: %s)", s.errb)
	}
	return nil
}

func text(id, target string) map[string]any {
	return map[string]any{"type": "explain", "id": id, "selection": map[string]any{
		"kind": "text", "text": map[string]any{"target": target, "before": "ctx before", "format": "prose"}}}
}

func pngWithMarker(t *testing.T, w, h int, marker bool) map[string]any {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			c := color.RGBA{240, 240, 240, 255}
			if marker && x < 10 && y < 10 {
				c = color.RGBA{255, 0, 255, 255}
			}
			img.Set(x, y, c)
		}
	}
	var buf bytes.Buffer
	png.Encode(&buf, img)
	return map[string]any{"mime": "image/png", "data": base64.StdEncoding.EncodeToString(buf.Bytes()), "width": w, "height": h}
}

func mockCalls(t *testing.T) []map[string]any {
	b, _ := os.ReadFile(filepath.Join(testDir, "mocklog", "calls.jsonl"))
	var calls []map[string]any
	for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		if line == "" {
			continue
		}
		var m map[string]any
		json.Unmarshal([]byte(line), &m)
		calls = append(calls, m)
	}
	return calls
}

func TestStatusIsFreeAndReportsModel(t *testing.T) {
	before := len(mockCalls(t))
	s := start(t, launcher)
	s.send(map[string]any{"type": "status", "id": "st"})
	m := s.recv()
	if m["type"] != "status" || m["model"] != "test-vendor/configured-model" || m["credentials"] != "present" || m["gate"] != "present" {
		t.Fatalf("status = %v", m)
	}
	if len(mockCalls(t)) != before {
		t.Fatal("status must not call upstream")
	}
}

func TestTextRoundTrip(t *testing.T) {
	before := len(mockCalls(t))
	s := start(t, launcher)
	msg := text("t1", "    indented code line\n\tkept")
	msg["selection"].(map[string]any)["page"] = map[string]any{
		"title": "Loops", "url": "http://127.0.0.1:8080/loops", "trail": []string{"Basics", "for loops"},
		"earlier": "A loop repeats a block.", "later": "Next: while loops.",
	}
	s.send(msg)
	m := s.recv()
	if m["type"] != "result" || m["id"] != "t1" || !strings.Contains(m["text"].(string), `indented code line\n\tkept`) {
		t.Fatalf("result = %v", m)
	}
	calls := mockCalls(t)
	if len(calls) != before+1 {
		t.Fatalf("want exactly one upstream call, got %d", len(calls)-before)
	}
	c := calls[len(calls)-1]
	if c["url"] != "https://openrouter.ai/api/v1/chat/completions" || c["model"] != "test-vendor/configured-model" ||
		c["auth_ok"] != true || c["system_ok"] != true {
		t.Fatalf("upstream call = %v", c)
	}
	if c["page_title"] != "Loops" || c["page_url"] != "http://127.0.0.1:8080/loops" || c["trail"] != "Basics > for loops" ||
		c["earlier"] != "A loop repeats a block." || c["later"] != "Next: while loops." {
		t.Fatalf("upstream call = %v", c)
	}
}

func gated(id, title, excerpt, rules string) map[string]any {
	msg := text(id, "a passage")
	sel := msg["selection"].(map[string]any)
	sel["page"] = map[string]any{"title": title, "url": "https://site.example/page"}
	sel["gate"] = map[string]any{"rules": rules, "excerpt": excerpt, "signals": map[string]any{"words": 900, "paragraphs": 9, "link_density": 0.1}}
	return msg
}

func TestPageCheckRoundTrip(t *testing.T) {
	s := start(t, launcher)
	cases := []struct {
		title, excerpt, rules string
		wantType, wantKind    string
		wantBy                string
		explained             bool
	}{
		{"A blog post", "Caches keep recent data close.", "unsure", "result", "article", "model", true},
		{"Shop MOCK_GATE_SHOP", "Add to cart", "unsure", "error", "product_or_shop", "model", false},
		{"Feed", "MOCK_GATE_UNSURE short posts", "unsure", "result", "feed_or_social", "model", true},
		{"Down MOCK_GATE_DOWN", "", "feed_or_social", "error", "feed_or_social", "rules", false},
		{"Down MOCK_GATE_DOWN", "", "unsure", "result", "unsure", "rules", true},
	}
	for i, tc := range cases {
		before := mockCalls(t)
		s.send(gated(fmt.Sprintf("g%d", i), tc.title, tc.excerpt, tc.rules))
		m := s.recv()
		g, _ := m["gate"].(map[string]any)
		if m["type"] != tc.wantType || g["kind"] != tc.wantKind || g["by"] != tc.wantBy {
			t.Fatalf("%s: reply %v", tc.title, m)
		}
		if tc.wantType == "error" && m["code"] != "not_an_article" {
			t.Fatalf("%s: code %v", tc.title, m["code"])
		}
		calls := mockCalls(t)[len(before):]
		if len(calls) == 0 || calls[0]["kind"] != "decision" || calls[0]["auth_ok"] != true || calls[0]["model"] != "typesafe/jev-1.14" ||
			calls[0]["url"] != "https://openrouter.ai/api/alpha/decisions" || calls[0]["page_title"] != tc.title {
			t.Fatalf("%s: decision call %v", tc.title, calls)
		}
		explains := 0
		for _, c := range calls {
			if c["kind"] == "explain" {
				explains++
			}
		}
		if (explains == 1) != tc.explained || len(calls) > 2 {
			t.Fatalf("%s: explain calls %d (want explained=%t)", tc.title, explains, tc.explained)
		}
	}
	// Without a gate field nothing is checked.
	before := len(mockCalls(t))
	s.send(text("plain", "x"))
	if m := s.recv(); m["type"] != "result" || m["gate"] != nil {
		t.Fatalf("ungated: %v", m)
	}
	if calls := mockCalls(t)[before:]; len(calls) != 1 || calls[0]["kind"] != "explain" {
		t.Fatalf("ungated calls: %v", calls)
	}
}

func TestAnswerStreams(t *testing.T) {
	s := start(t, launcher)
	before := len(mockCalls(t))
	s.send(text("st1", "MOCK_STREAM_SLOW a passage that streams"))
	m := s.recv()
	full, _ := m["text"].(string)
	if m["type"] != "result" || !strings.Contains(full, "## Reading on") {
		t.Fatalf("result = %v", m)
	}
	streamed := s.deltas["st1"].String()
	if len(streamed) < len(full)/2 || !strings.HasPrefix(full, strings.TrimSpace(streamed)[:20]) {
		t.Fatalf("deltas did not carry the answer as it was written: %q", streamed)
	}
	if c := mockCalls(t)[before]; c["stream"] != true {
		t.Fatalf("upstream call did not ask for a stream: %v", c)
	}

	s.send(text("st2", "MOCK_STREAM_ERROR fails half-way"))
	m = s.recv()
	if m["type"] != "error" || m["code"] != "upstream_error" || strings.Contains(fmt.Sprint(m["message"]), "mock:") {
		t.Fatalf("mid-stream failure = %v", m)
	}
}

func TestInvalidReplyIsRetriedOnceWithTheProblems(t *testing.T) {
	s := start(t, launcher)
	before := len(mockCalls(t))
	s.send(text("iv1", "MOCK_INVALID_ONCE a passage"))
	m := s.recv()
	if m["type"] != "retry" || !strings.Contains(fmt.Sprint(m["problems"]), `unexpected field "quiz"`) {
		t.Fatalf("want a retry frame first, got %v", m)
	}
	m = s.recv()
	js, _ := m["json"].(map[string]any)
	if m["type"] != "result" || m["attempts"] != 2.0 || js["reading_on"] == nil || js["quiz"] != nil {
		t.Fatalf("result after retry = %v", m)
	}
	calls := mockCalls(t)[before:]
	if len(calls) != 2 || calls[0]["attempt"] != 1.0 || calls[1]["attempt"] != 2.0 || calls[1]["schema_ok"] != true ||
		!strings.Contains(fmt.Sprint(calls[1]["retry"]), `unexpected field "quiz"`) || calls[1]["target"] != "MOCK_INVALID_ONCE a passage" {
		t.Fatalf("upstream calls = %v", calls)
	}

	before = len(mockCalls(t))
	s.send(text("iv2", "MOCK_INVALID_ALWAYS a passage"))
	if m := s.recv(); m["type"] != "retry" {
		t.Fatalf("want retry, got %v", m)
	}
	if m := s.recv(); m["type"] != "error" || m["code"] != "invalid_reply" {
		t.Fatalf("want invalid_reply, got %v", m)
	}
	if n := len(mockCalls(t)) - before; n != 2 {
		t.Fatalf("want exactly one retry, got %d calls", n)
	}
}

func TestImageRoundTripLabelsAndMarker(t *testing.T) {
	s := start(t, launcher)
	s.send(map[string]any{"type": "explain", "id": "i1", "selection": map[string]any{
		"kind": "image", "target": pngWithMarker(t, 120, 80, false), "context": pngWithMarker(t, 40, 30, true)}})
	m := s.recv()
	txt, _ := m["text"].(string)
	if m["type"] != "result" || !strings.Contains(txt, "target image 120x80 marker_px=0") || !strings.Contains(txt, "context image 40x30 marker_px=100") {
		t.Fatalf("result = %v", m)
	}
}

func TestCancelAndErrors(t *testing.T) {
	s := start(t, launcher)
	s.send(text("slow", "MOCK_SLOW"))
	time.Sleep(300 * time.Millisecond)
	s.send(map[string]any{"type": "cancel", "id": "slow"})
	if m := s.recv(); m["type"] != "cancelled" || m["id"] != "slow" {
		t.Fatalf("cancel = %v", m)
	}
	s.send(text("p", "MOCK_402"))
	if m := s.recv(); m["code"] != "insufficient_credits" {
		t.Fatalf("402 = %v", m)
	}
	s.send(text("k", "MOCK_401"))
	if m := s.recv(); m["code"] != "invalid_credentials" {
		t.Fatalf("401 = %v", m)
	}
	s.send(map[string]any{"type": "explain", "id": "bad", "selection": map[string]any{"kind": "file", "path": "/etc/passwd"}})
	if m := s.recv(); m["code"] != "invalid_request" {
		t.Fatalf("malformed = %v", m)
	}
	s.send(map[string]any{"type": "status", "id": "after"})
	if m := s.recv(); m["type"] != "status" {
		t.Fatalf("session should survive: %v", m)
	}
}

func TestOversizedFrameEndsSession(t *testing.T) {
	s := start(t, launcher)
	var hdr [4]byte
	binary.LittleEndian.PutUint32(hdr[:], nativemsg.MaxIncoming+1)
	s.in.Write(hdr[:])
	if m := s.recv(); m["code"] != "message_too_large" {
		t.Fatalf("got %v", m)
	}
	done := make(chan error, 1)
	go func() { done <- s.cmd.Wait() }()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("session did not end")
	}
}

func execProcs(t *testing.T) int {
	out, _ := exec.Command(docker, "top", container).Output()
	return strings.Count(string(out), "ask-feynman native")
}

func TestDisconnectLeavesNoProcess(t *testing.T) {
	s := start(t, launcher)
	s.send(text("d", "MOCK_SLOW"))
	time.Sleep(500 * time.Millisecond)
	if execProcs(t) == 0 {
		t.Fatal("expected a running native session in the container")
	}
	s.in.Close() // Chrome closing the port
	s.cmd.Wait()
	deadline := time.Now().Add(10 * time.Second)
	for execProcs(t) > 0 {
		if time.Now().After(deadline) {
			t.Fatal("native process lingered in the container after disconnect")
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func TestActionableDockerFailures(t *testing.T) {
	dir := filepath.Join(testDir, "failures")
	mk := func(name, container, host string) string {
		d := filepath.Join(dir, name)
		os.MkdirAll(d, 0o755)
		data, _ := os.ReadFile(launcher)
		bin := filepath.Join(d, "ask-feynman-host")
		os.WriteFile(bin, data, 0o755)
		writeConfig(bin, container, host)
		return bin
	}
	host, _ := exec.Command(docker, "context", "inspect", "--format", "{{.Endpoints.docker.Host}}").Output()
	h := strings.TrimSpace(string(host))

	cases := map[string]struct{ bin, code string }{
		"missing container": {mk("missing", "ask-feynman-does-not-exist", h), "container_missing"},
		"docker stopped":    {mk("down", container, "unix:///nonexistent/docker.sock"), "docker_not_running"},
	}
	noCfg := filepath.Join(dir, "nocfg")
	os.MkdirAll(noCfg, 0o755)
	data, _ := os.ReadFile(launcher)
	os.WriteFile(filepath.Join(noCfg, "ask-feynman-host"), data, 0o755)
	cases["no config"] = struct{ bin, code string }{filepath.Join(noCfg, "ask-feynman-host"), "launcher_config_missing"}

	for name, tc := range cases {
		s := start(t, tc.bin)
		m := s.recv()
		if m["type"] != "host_error" || m["code"] != tc.code || m["message"] == "" {
			t.Errorf("%s: got %v", name, m)
		}
	}

	// Stopped container.
	stopped := "ask-feynman-it-stopped"
	exec.Command(docker, "rm", "-f", stopped).Run()
	run(t, nil, docker, "create", "--name", stopped, "--network", "none", "ask-feynman-backend:test")
	defer exec.Command(docker, "rm", "-f", stopped).Run()
	s := start(t, mk("stopped", stopped, h))
	if m := s.recv(); m["code"] != "container_stopped" {
		t.Errorf("stopped: got %v", m)
	}
}
