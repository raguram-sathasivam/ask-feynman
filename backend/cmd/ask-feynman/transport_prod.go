//go:build !mockupstream

package main

import (
	"net/http"
	"time"
)

const transportName = "https"

// transport returns the production HTTPS transport. Proxy settings from the
// environment are ignored so requests go straight to the fixed endpoint.
func transport() http.RoundTripper {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.Proxy = nil
	t.ResponseHeaderTimeout = 90 * time.Second
	t.MaxResponseHeaderBytes = 64 << 10
	return t
}
