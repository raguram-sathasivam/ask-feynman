//go:build mockupstream

package main

import (
	"net/http"
	"os"
	"strings"

	"askfeynman/internal/feynman"
	"askfeynman/internal/gate"
	"askfeynman/internal/mockupstream"
	"askfeynman/internal/openrouter"
)

const transportName = "MOCK (test build, no network)"

func transport() http.RoundTripper {
	key, _ := os.ReadFile(openrouter.SecretPath)
	jev, _ := os.ReadFile(gate.SecretPath)
	model, _ := openrouter.ModelFromEnv(os.Getenv)
	return &mockupstream.Transport{Key: strings.TrimSpace(string(key)), JevKey: strings.TrimSpace(string(jev)), SystemPrompt: feynman.SystemPrompt, Model: model}
}
