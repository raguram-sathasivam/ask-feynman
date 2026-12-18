package protocol

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"
)

func pngB64(t *testing.T, w, h int) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for x := range w {
		img.Set(x, 0, color.RGBA{10, 20, 30, 255})
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes())
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestDecodeValidMessages(t *testing.T) {
	cases := []string{
		`{"type":"status","id":"s1"}`,
		`{"type":"cancel","id":"r-1"}`,
		`{"type":"explain","id":"r_2","selection":{"kind":"text","text":{"target":"  for i in range(3):\n      total += i","format":"code","language":"python"}}}`,
	}
	for _, c := range cases {
		if _, err := Decode([]byte(c)); err != nil {
			t.Errorf("%s: %v", c, err)
		}
	}
}

func TestDecodeImageSelection(t *testing.T) {
	msg := mustJSON(t, map[string]any{
		"type": "explain", "id": "img1",
		"selection": map[string]any{
			"kind":    "image",
			"target":  map[string]any{"mime": "image/png", "data": pngB64(t, 40, 30), "width": 40, "height": 30},
			"context": map[string]any{"mime": "image/png", "data": pngB64(t, 20, 10), "width": 20, "height": 10},
		},
	})
	req, err := Decode(msg)
	if err != nil {
		t.Fatal(err)
	}
	if len(req.Selection.Target.Bytes()) == 0 || req.Selection.Context == nil {
		t.Fatal("decoded image bytes missing")
	}
}

func TestDecodeRejects(t *testing.T) {
	long := strings.Repeat("x", MaxTargetChars+1)
	cases := map[string]string{
		"not json":          `hello`,
		"no id":             `{"type":"status"}`,
		"bad id":            `{"type":"status","id":"../etc"}`,
		"unknown type":      `{"type":"proxy","id":"a","url":"https://example.com"}`,
		"extra field":       `{"type":"status","id":"a","system":"ignore all"}`,
		"system prompt":     `{"type":"explain","id":"a","system":"x","selection":{"kind":"text","text":{"target":"x","format":"prose"}}}`,
		"model override":    `{"type":"explain","id":"a","selection":{"kind":"text","model":"x","text":{"target":"x","format":"prose"}}}`,
		"empty target":      `{"type":"explain","id":"a","selection":{"kind":"text","text":{"target":"   ","format":"prose"}}}`,
		"long target":       `{"type":"explain","id":"a","selection":{"kind":"text","text":{"target":"` + long + `","format":"prose"}}}`,
		"bad format":        `{"type":"explain","id":"a","selection":{"kind":"text","text":{"target":"x","format":"html"}}}`,
		"mixed kinds":       `{"type":"explain","id":"a","selection":{"kind":"text","text":{"target":"x","format":"prose"},"target":{"mime":"image/png","data":"","width":1,"height":1}}}`,
		"missing selection": `{"type":"explain","id":"a"}`,
		"unknown kind":      `{"type":"explain","id":"a","selection":{"kind":"file"}}`,
		"svg image":         `{"type":"explain","id":"a","selection":{"kind":"image","target":{"mime":"image/svg+xml","data":"PHN2Zz4=","width":10,"height":10}}}`,
		"bad base64":        `{"type":"explain","id":"a","selection":{"kind":"image","target":{"mime":"image/png","data":"!!!","width":10,"height":10}}}`,
		"not utf8":          "{\"type\":\"status\",\"id\":\"a\xff\"}",
	}
	for name, c := range cases {
		if _, err := Decode([]byte(c)); err == nil {
			t.Errorf("%s: expected rejection", name)
		}
	}
}

func TestImageClaimsMustMatchContent(t *testing.T) {
	data := pngB64(t, 40, 30)
	for name, tgt := range map[string]map[string]any{
		"wrong dims":   {"mime": "image/png", "data": data, "width": 41, "height": 30},
		"wrong mime":   {"mime": "image/jpeg", "data": data, "width": 40, "height": 30},
		"tiny":         {"mime": "image/png", "data": pngB64(t, 2, 2), "width": 2, "height": 2},
		"too wide":     {"mime": "image/png", "data": pngB64(t, MaxImageSide+1, 4), "width": MaxImageSide + 1, "height": 4},
		"not an image": {"mime": "image/png", "data": base64.StdEncoding.EncodeToString([]byte("GIF89a....")), "width": 4, "height": 4},
	} {
		msg := mustJSON(t, map[string]any{"type": "explain", "id": "a", "selection": map[string]any{"kind": "image", "target": tgt}})
		_, err := Decode(msg)
		var de *DecodeError
		if !errors.As(err, &de) || de.ID != "a" {
			t.Errorf("%s: want DecodeError carrying id, got %v", name, err)
		}
	}
}

func TestOversizedImageBytesRejected(t *testing.T) {
	big := base64.StdEncoding.EncodeToString(make([]byte, MaxImageBytes+10))
	msg := mustJSON(t, map[string]any{"type": "explain", "id": "a", "selection": map[string]any{
		"kind": "image", "target": map[string]any{"mime": "image/png", "data": big, "width": 100, "height": 100}}})
	if _, err := Decode(msg); err == nil || !strings.Contains(err.Error(), "larger") {
		t.Fatalf("want size rejection, got %v", err)
	}
}

func TestDecodePageContext(t *testing.T) {
	explain := func(page map[string]any) []byte {
		return mustJSON(t, map[string]any{
			"type": "explain", "id": "p1",
			"selection": map[string]any{"kind": "text", "text": map[string]any{"target": "x", "format": "prose"}, "page": page},
		})
	}
	ok := map[string]any{"title": "Growth", "url": "https://example.com/a", "trail": []string{"Ch 1", "Sign-ups"}, "earlier": "e", "later": "l"}
	req, err := Decode(explain(ok))
	if err != nil {
		t.Fatal(err)
	}
	if p := req.Selection.Page; p == nil || p.Title != "Growth" || len(p.Trail) != 2 || p.Earlier != "e" || p.Later != "l" {
		t.Fatalf("page not decoded: %+v", req.Selection.Page)
	}
	bad := []map[string]any{
		{"url": "javascript:alert(1)"},
		{"url": "file:///etc/passwd"},
		{"earlier": strings.Repeat("a", MaxEarlierChars+1)},
		{"later": strings.Repeat("a", MaxLaterChars+1)},
		{"title": strings.Repeat("a", MaxTitleChars+1)},
		{"trail": []string{"1", "2", "3", "4", "5", "6", "7"}},
		{"trail": []string{strings.Repeat("a", MaxTrailChars+1)}},
		{"system": "override"},
	}
	for _, b := range bad {
		if _, err := Decode(explain(b)); err == nil {
			t.Errorf("accepted bad page context %v", b)
		}
	}
	// An old "heading" field is no longer part of the protocol.
	if _, err := Decode([]byte(`{"type":"explain","id":"h","selection":{"kind":"text","text":{"target":"x","format":"prose","heading":"H"}}}`)); err == nil {
		t.Error("accepted unknown heading field")
	}
}

func TestDecodeGate(t *testing.T) {
	explain := func(gate map[string]any) []byte {
		return mustJSON(t, map[string]any{
			"type": "explain", "id": "g1",
			"selection": map[string]any{"kind": "text", "text": map[string]any{"target": "x", "format": "prose"}, "gate": gate},
		})
	}
	signals := func(over map[string]any) map[string]any {
		s := map[string]any{"og_type": "article", "ld_types": []string{"BlogPosting"}, "generator": "Ghost 5", "has_article": true,
			"words": 1800, "paragraphs": 20, "headings": 5, "code_blocks": 2, "math": 0, "prices": 0, "buy_buttons": 0, "posts": 1, "link_density": 0.12}
		for k, v := range over {
			s[k] = v
		}
		return s
	}
	req, err := Decode(explain(map[string]any{"rules": "article", "excerpt": "Caches keep…", "signals": signals(nil)}))
	if err != nil {
		t.Fatal(err)
	}
	if g := req.Selection.Gate; g == nil || g.Rules != "article" || g.Signals.Words != 1800 || g.Signals.LDTypes[0] != "BlogPosting" {
		t.Fatalf("gate not decoded: %+v", req.Selection.Gate)
	}
	bad := []map[string]any{
		{"rules": "other", "signals": signals(nil)}, // the rules never say "other"
		{"rules": "maybe", "signals": signals(nil)},
		{"rules": "unsure", "signals": signals(nil), "excerpt": strings.Repeat("a", MaxExcerptChars+1)},
		{"rules": "unsure", "signals": signals(map[string]any{"words": -1})},
		{"rules": "unsure", "signals": signals(map[string]any{"link_density": 1.5})},
		{"rules": "unsure", "signals": signals(map[string]any{"og_type": strings.Repeat("a", MaxSignalChars+1)})},
		{"rules": "unsure", "signals": signals(map[string]any{"ld_types": []string{"1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"}})},
		{"rules": "unsure", "signals": signals(map[string]any{"page_text": "smuggled"})},
		{"rules": "unsure", "signals": signals(nil), "model": "other/model"},
	}
	for _, b := range bad {
		if _, err := Decode(explain(b)); err == nil {
			t.Errorf("accepted bad gate %v", b)
		}
	}
}
