package answer

import (
	"encoding/json"
	"sort"
)

// SchemaName is the name sent with the schema in response_format.
const SchemaName = "feynman_answer"

// Schema is the JSON Schema sent as response_format. It follows the rules of
// strict structured outputs (every property required, no additional
// properties) and describes structure only; Parse enforces the limits.
var Schema = mustJSON(obj(map[string]any{
	"core_idea":   str("One or two plain sentences: what the selected thing is for or what problem it solves. No jargon, no Markdown heading."),
	"explanation": str("The explanation in Markdown, built up from an everyday example. No diagram blocks and no closing section."),
	"diagrams": map[string]any{
		"type":        "array",
		"description": "Zero, one or two diagrams that add to the explanation. Usually empty.",
		"items":       map[string]any{"anyOf": []any{flowSchema, lineSchema, barSchema, scaleSchema}},
	},
	"reading_on": str("Two to four sentences on what to watch for in the rest of the page. Plain sentences, no heading."),
}))

var (
	labeled = func(fields map[string]any) map[string]any {
		fields["label"] = str("")
		return obj(fields)
	}
	spans = arr(labeled(map[string]any{"from": num(), "to": num()}))

	flowSchema = obj(map[string]any{
		"type":      enum("flow"),
		"caption":   str(""),
		"direction": enum("down", "right"),
		"nodes":     arr(obj(map[string]any{"id": str(""), "label": str("")})),
		"edges":     arr(labeled(map[string]any{"from": str("node id"), "to": str("node id")})),
	})
	lineSchema = obj(map[string]any{
		"type":    enum("line"),
		"caption": str(""),
		"x":       str("x-axis label"),
		"y":       str("y-axis label"),
		"series": arr(obj(map[string]any{
			"name":   str(""),
			"points": arr(map[string]any{"type": "array", "items": num()}),
		})),
		"marks": arr(labeled(map[string]any{"x": num()})),
		"spans": spans,
	})
	barSchema = obj(map[string]any{
		"type":    enum("bar"),
		"caption": str(""),
		"y":       str("value label"),
		"bars":    arr(labeled(map[string]any{"value": num()})),
	})
	scaleSchema = obj(map[string]any{
		"type":    enum("scale"),
		"caption": str(""),
		"min":     num(),
		"max":     num(),
		"points":  arr(labeled(map[string]any{"value": num()})),
		"spans":   spans,
	})
)

func obj(props map[string]any) map[string]any {
	req := make([]string, 0, len(props))
	for k := range props {
		req = append(req, k)
	}
	sort.Strings(req)
	return map[string]any{"type": "object", "properties": props, "required": req, "additionalProperties": false}
}

func str(desc string) map[string]any {
	if desc == "" {
		return map[string]any{"type": "string"}
	}
	return map[string]any{"type": "string", "description": desc}
}

func num() map[string]any             { return map[string]any{"type": "number"} }
func arr(items any) map[string]any    { return map[string]any{"type": "array", "items": items} }
func enum(v ...string) map[string]any { return map[string]any{"type": "string", "enum": v} }

func mustJSON(v any) json.RawMessage {
	b, err := marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}
