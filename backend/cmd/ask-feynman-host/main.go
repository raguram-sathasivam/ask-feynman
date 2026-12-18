// Command ask-feynman-host is the minimal native messaging launcher that
// Chrome starts. Chrome's arguments (the caller origin) are ignored; page data
// arrives only on stdin and is never interpreted here.
package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"syscall"

	"askfeynman/internal/launcher"
)

func main() {
	exe, err := os.Executable()
	if err == nil {
		exe, err = filepath.EvalSymlinks(exe)
	}
	if err != nil {
		fail(&launcher.Failure{Code: launcher.CodeConfigMissing, Message: "The launcher could not locate itself. Rerun ./scripts/install.sh."})
	}
	cfg, err := launcher.LoadConfig(filepath.Join(filepath.Dir(exe), launcher.ConfigName))
	if err != nil {
		fmt.Fprintln(os.Stderr, "ask-feynman-host:", err)
		fail(&launcher.Failure{Code: launcher.CodeConfigMissing, Message: "The launcher configuration is missing or invalid. Rerun ./scripts/install.sh."})
	}
	if f := launcher.Diagnose(context.Background(), cfg, launcher.ExecRunner); f != nil {
		fail(f)
	}
	// Replace this process so Chrome's pipes connect straight to docker exec.
	err = syscall.Exec(cfg.Docker, cfg.ExecArgv(), cfg.Env())
	fmt.Fprintln(os.Stderr, "ask-feynman-host: exec docker:", err)
	fail(&launcher.Failure{Code: launcher.CodeDockerCLIMissing, Message: "The Docker CLI could not be started. Rerun ./scripts/install.sh."})
}

func fail(f *launcher.Failure) {
	fmt.Fprintf(os.Stderr, "ask-feynman-host: %s: %s\n", f.Code, f.Message)
	_ = launcher.WriteHostError(os.Stdout, f)
	os.Exit(1)
}
