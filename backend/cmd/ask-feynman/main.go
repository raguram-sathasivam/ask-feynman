// Command ask-feynman is the containerised backend.
//
//	ask-feynman native       one Native Messaging session on stdin/stdout
//	ask-feynman serve        keep the container running (the default command)
//	ask-feynman healthcheck  exit 0 if the binary can run
//	ask-feynman eval -model vendor/a [-model vendor/b]
//	                         answer the task set on stdin with each model
//	                         (makes real, billed requests; see eval/README.md)
package main

import (
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"

	"askfeynman/internal/feynman"
	"askfeynman/internal/gate"
	"askfeynman/internal/host"
	"askfeynman/internal/openrouter"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	// Stdout is reserved for protocol frames; every log goes to stderr.
	logger := log.New(os.Stderr, "ask-feynman: ", log.LstdFlags)
	log.SetOutput(os.Stderr)

	cmd := "serve"
	if len(os.Args) > 1 {
		cmd = os.Args[1]
	}
	model, problem := openrouter.ModelFromEnv(os.Getenv)
	switch cmd {
	case "native":
		if problem != "" {
			logger.Print(problem)
		}
		client := openrouter.New(transport(), openrouter.FileKey(openrouter.SecretPath), model)
		check := gate.New(transport(), openrouter.FileKey(gate.SecretPath))
		if err := host.Serve(os.Stdin, os.Stdout, client, check, version, logger); err != nil {
			logger.Printf("session ended: %v", err)
			os.Exit(1)
		}
	case "serve":
		if problem != "" {
			logger.Print(problem)
		}
		client := openrouter.New(transport(), openrouter.FileKey(openrouter.SecretPath), model)
		creds := "missing (set OPENROUTER_API_KEY in .env and recreate the container)"
		if client.CredentialsPresent() {
			creds = "present"
		}
		gateKey := "missing (set OPENROUTER_JEV_API_KEY in .env; page rules decide meanwhile)"
		if gate.New(transport(), openrouter.FileKey(gate.SecretPath)).KeyPresent() {
			gateKey = "present"
		}
		logger.Printf("ready: version=%s model=%s credentials=%s page-check=%s page-check-key=%s transport=%s instruction=%d chars",
			version, client.Model(), creds, gate.Model, gateKey, transportName, len(feynman.SystemPrompt))
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, syscall.SIGTERM, syscall.SIGINT)
		<-sig
	case "healthcheck":
		os.Exit(0)
	case "eval":
		if err := runEval(os.Args[2:], os.Stdin, os.Stdout, logger); err != nil {
			logger.Printf("eval: %v", err)
			os.Exit(1)
		}
	default:
		fmt.Fprintln(os.Stderr, "usage: ask-feynman native|serve|healthcheck|eval")
		os.Exit(2)
	}
}
