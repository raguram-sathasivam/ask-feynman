// Package launcher is the transport-only bridge Chrome starts as the native
// messaging host. It reads a fixed config written at install time, checks that
// Docker and the backend container are usable, and then replaces itself with
// `docker exec -i <container> /app/ask-feynman native`. It never reads or
// forwards page data itself and never builds a shell command.
package launcher

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"askfeynman/internal/nativemsg"
)

// ConfigName is the config file next to the launcher binary.
const ConfigName = "launcher.json"

// Config is written by scripts/install.sh.
type Config struct {
	Docker       string `json:"docker"`        // absolute path of the docker CLI
	DockerHost   string `json:"docker_host"`   // e.g. unix:///Users/me/.orbstack/run/docker.sock
	DockerConfig string `json:"docker_config"` // isolated, empty docker CLI config dir
	Container    string `json:"container"`     // fixed container name
	Home         string `json:"home"`
	ProjectDir   string `json:"project_dir"` // used only in recovery messages
}

var containerName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$`)

// LoadConfig reads and validates the config.
func LoadConfig(path string) (*Config, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var c Config
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return nil, fmt.Errorf("parse %s: %w", path, err)
	}
	switch {
	case !filepath.IsAbs(c.Docker):
		return nil, errors.New("docker path must be absolute")
	case !containerName.MatchString(c.Container):
		return nil, errors.New("invalid container name")
	case c.DockerHost != "" && !strings.HasPrefix(c.DockerHost, "unix://") && !strings.HasPrefix(c.DockerHost, "tcp://"):
		return nil, errors.New("docker_host must be a unix:// or tcp:// URL")
	case c.DockerConfig != "" && !filepath.IsAbs(c.DockerConfig):
		return nil, errors.New("docker_config must be absolute")
	case !filepath.IsAbs(c.Home):
		return nil, errors.New("home must be absolute")
	}
	return &c, nil
}

// Env is the complete, minimal environment for the docker CLI. Nothing from
// Chrome's environment is inherited.
func (c *Config) Env() []string {
	env := []string{
		"HOME=" + c.Home,
		"PATH=" + filepath.Dir(c.Docker) + ":/usr/bin:/bin:/usr/sbin:/sbin",
		"LANG=C",
	}
	if c.DockerHost != "" {
		env = append(env, "DOCKER_HOST="+c.DockerHost)
	}
	if c.DockerConfig != "" {
		env = append(env, "DOCKER_CONFIG="+c.DockerConfig)
	}
	return env
}

// ExecArgv is the fixed argv for the session. No TTY is allocated (-i only),
// so Native Messaging frames pass through stdin/stdout unchanged.
func (c *Config) ExecArgv() []string {
	return []string{"docker", "exec", "-i", c.Container, "/app/ask-feynman", "native"}
}

// Failure codes sent to the extension as {"type":"host_error",...}.
const (
	CodeConfigMissing    = "launcher_config_missing"
	CodeDockerCLIMissing = "docker_cli_missing"
	CodeDockerNotRunning = "docker_not_running"
	CodeContainerMissing = "container_missing"
	CodeContainerStopped = "container_stopped"
)

// Failure is an actionable problem detected before the session starts.
type Failure struct {
	Code    string
	Message string
}

// Runner runs a command with a fixed argv and returns stdout, stderr and the error.
type Runner func(ctx context.Context, path string, argv []string, env []string) (string, string, error)

// ExecRunner runs commands with os/exec.
func ExecRunner(ctx context.Context, path string, argv []string, env []string) (string, string, error) {
	cmd := exec.CommandContext(ctx, path, argv[1:]...)
	cmd.Env = env
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	err := cmd.Run()
	return out.String(), errb.String(), err
}

func startHint(c *Config) string {
	if c.ProjectDir != "" {
		return fmt.Sprintf("cd %q && ./scripts/start.sh", c.ProjectDir)
	}
	return "./scripts/start.sh in the ask-feynman folder"
}

// Diagnose returns nil when the container is running, or the specific problem.
func Diagnose(ctx context.Context, c *Config, run Runner) *Failure {
	if st, err := os.Stat(c.Docker); err != nil || st.IsDir() || st.Mode()&0o111 == 0 {
		return &Failure{CodeDockerCLIMissing, fmt.Sprintf("The Docker CLI was not found at %s. Install or start Docker (OrbStack or Docker Desktop), then rerun ./scripts/install.sh.", c.Docker)}
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	out, errOut, err := run(ctx, c.Docker, []string{"docker", "inspect", "--type", "container", "--format", "{{.State.Status}}", c.Container}, c.Env())
	if err == nil {
		state := strings.TrimSpace(out)
		if state == "running" {
			return nil
		}
		return &Failure{CodeContainerStopped, fmt.Sprintf("The Ask Feynman container is %s. Start it with: %s", state, startHint(c))}
	}
	low := strings.ToLower(errOut)
	if strings.Contains(low, "no such object") || strings.Contains(low, "no such container") {
		return &Failure{CodeContainerMissing, fmt.Sprintf("The Ask Feynman container (%s) does not exist. Create it with: %s", c.Container, startHint(c))}
	}
	return &Failure{CodeDockerNotRunning, "Docker is not running or not reachable. Start OrbStack or Docker Desktop, wait until it is ready, then try again."}
}

// WriteHostError sends one framed host_error message to Chrome.
func WriteHostError(w io.Writer, f *Failure) error {
	b, err := json.Marshal(map[string]string{"type": "host_error", "code": f.Code, "message": f.Message})
	if err != nil {
		return err
	}
	return nativemsg.WriteFrame(w, b)
}
