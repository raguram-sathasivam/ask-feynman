package launcher

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"askfeynman/internal/nativemsg"
)

func testConfig(t *testing.T) *Config {
	dir := t.TempDir()
	docker := filepath.Join(dir, "docker")
	if err := os.WriteFile(docker, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return &Config{Docker: docker, Container: "ask-feynman", Home: dir, DockerHost: "unix:///tmp/x.sock", ProjectDir: "/p"}
}

func TestLoadConfigValidation(t *testing.T) {
	dir := t.TempDir()
	write := func(v any) string {
		p := filepath.Join(dir, "launcher.json")
		b, _ := json.Marshal(v)
		os.WriteFile(p, b, 0o600)
		return p
	}
	good := map[string]any{"docker": "/usr/local/bin/docker", "container": "ask-feynman", "home": "/Users/x"}
	if _, err := LoadConfig(write(good)); err != nil {
		t.Fatal(err)
	}
	for name, mut := range map[string]func(m map[string]any){
		"relative docker": func(m map[string]any) { m["docker"] = "docker" },
		"shell in name":   func(m map[string]any) { m["container"] = "x; rm -rf ~" },
		"flag as name":    func(m map[string]any) { m["container"] = "--privileged" },
		"unknown field":   func(m map[string]any) { m["extra"] = "1" },
		"bad docker host": func(m map[string]any) { m["docker_host"] = "ssh://evil" },
		"relative home":   func(m map[string]any) { m["home"] = "~" },
	} {
		m := map[string]any{}
		for k, v := range good {
			m[k] = v
		}
		mut(m)
		if _, err := LoadConfig(write(m)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestExecArgvIsFixedAndHasNoTTY(t *testing.T) {
	c := testConfig(t)
	got := strings.Join(c.ExecArgv(), " ")
	if got != "docker exec -i ask-feynman /app/ask-feynman native" {
		t.Fatalf("argv = %q", got)
	}
	for _, a := range c.ExecArgv() {
		if a == "-t" || a == "-it" || a == "--tty" {
			t.Fatal("TTY must not be allocated")
		}
	}
}

func TestEnvIsMinimal(t *testing.T) {
	t.Setenv("OPENROUTER_API_KEY", "should-not-leak")
	c := testConfig(t)
	env := strings.Join(c.Env(), "\n")
	if strings.Contains(env, "should-not-leak") || !strings.Contains(env, "DOCKER_HOST=unix:///tmp/x.sock") || !strings.Contains(env, "PATH="+filepath.Dir(c.Docker)) {
		t.Fatalf("env = %s", env)
	}
}

func TestDiagnose(t *testing.T) {
	c := testConfig(t)
	cases := []struct {
		out, errOut string
		err         error
		want        string
	}{
		{"running\n", "", nil, ""},
		{"exited\n", "", nil, CodeContainerStopped},
		{"", "Error: No such object: ask-feynman", errors.New("exit 1"), CodeContainerMissing},
		{"", "Cannot connect to the Docker daemon at unix:///x.sock. Is the docker daemon running?", errors.New("exit 1"), CodeDockerNotRunning},
		{"", "", context.DeadlineExceeded, CodeDockerNotRunning},
	}
	for _, tc := range cases {
		var gotArgv []string
		f := Diagnose(context.Background(), c, func(_ context.Context, path string, argv, env []string) (string, string, error) {
			gotArgv = argv
			if path != c.Docker {
				t.Errorf("ran %s", path)
			}
			return tc.out, tc.errOut, tc.err
		})
		code := ""
		if f != nil {
			code = f.Code
			if !strings.Contains(f.Message, "start") && !strings.Contains(f.Message, "Start") {
				t.Errorf("%s: message lacks recovery step: %s", code, f.Message)
			}
		}
		if code != tc.want {
			t.Errorf("want %q got %q", tc.want, code)
		}
		if gotArgv[len(gotArgv)-1] != "ask-feynman" {
			t.Errorf("container not last fixed arg: %v", gotArgv)
		}
	}

	c.Docker = filepath.Join(t.TempDir(), "missing-docker")
	if f := Diagnose(context.Background(), c, nil); f == nil || f.Code != CodeDockerCLIMissing {
		t.Fatalf("got %+v", f)
	}
}

func TestWriteHostErrorIsOneFrame(t *testing.T) {
	var buf bytes.Buffer
	if err := WriteHostError(&buf, &Failure{CodeDockerNotRunning, "Docker is not running."}); err != nil {
		t.Fatal(err)
	}
	b, err := nativemsg.ReadFrame(&buf, nativemsg.MaxOutgoing)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]string
	if err := json.Unmarshal(b, &m); err != nil || m["type"] != "host_error" || m["code"] != CodeDockerNotRunning {
		t.Fatalf("frame = %s", b)
	}
	if buf.Len() != 0 {
		t.Fatal("extra bytes after frame")
	}
}
