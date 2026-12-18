// Package answer defines the JSON shape every explanation must have, checks
// each model reply against it, and turns a valid reply into the Markdown the
// side panel draws.
//
// The schema sent to OpenRouter (Schema) describes the structure only. Parse
// enforces that structure strictly and adds the limits the panel needs
// (lengths, item counts, diagram consistency), so a provider that ignores
// response_format, or one that follows the structure but breaks a limit, is
// still caught. Its error text is precise enough to send back to the model.
package answer

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"sort"
	"strings"
	"unicode/utf8"
)

// Limits on a reply. Diagram limits mirror extension/src/shared/diagram.ts.
const (
	MaxCoreIdea    = 400
	MaxExplanation = 12000
	MaxReadingOn   = 1200
	MaxDiagrams    = 2
	MaxCaption     = 160
	MaxLabel       = 60
	MaxID          = 40
	MaxNodes       = 10
	MaxEdges       = 14
	MaxSeries      = 4
	MaxPoints      = 50
	MaxBars        = 12
	MaxScalePoints = 10
	MaxMarks       = 6
	MaxSpans       = 4
	// maxErrors bounds how many problems one error message lists.
	maxErrors = 6
)

// Reply is a validated answer.
type Reply struct {
	CoreIdea    string    `json:"core_idea"`
	Explanation string    `json:"explanation"`
	Diagrams    []Diagram `json:"diagrams"`
	ReadingOn   string    `json:"reading_on"`
}

// Diagram is one of Flow, Line, Bar or Scale.
type Diagram interface{ kind() string }

type Flow struct {
	Type      string `json:"type"`
	Caption   string `json:"caption"`
	Direction string `json:"direction"`
	Nodes     []Node `json:"nodes"`
	Edges     []Edge `json:"edges"`
}
type Node struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}
type Edge struct {
	From  string `json:"from"`
	To    string `json:"to"`
	Label string `json:"label"`
}

type Line struct {
	Type    string   `json:"type"`
	Caption string   `json:"caption"`
	X       string   `json:"x"`
	Y       string   `json:"y"`
	Series  []Series `json:"series"`
	Marks   []Mark   `json:"marks"`
	Spans   []Span   `json:"spans"`
}
type Series struct {
	Name   string       `json:"name"`
	Points [][2]float64 `json:"points"`
}
type Mark struct {
	X     float64 `json:"x"`
	Label string  `json:"label"`
}
type Span struct {
	From  float64 `json:"from"`
	To    float64 `json:"to"`
	Label string  `json:"label"`
}

type Bar struct {
	Type    string    `json:"type"`
	Caption string    `json:"caption"`
	Y       string    `json:"y"`
	Bars    []BarItem `json:"bars"`
}
type BarItem struct {
	Label string  `json:"label"`
	Value float64 `json:"value"`
}

type Scale struct {
	Type    string       `json:"type"`
	Caption string       `json:"caption"`
	Min     float64      `json:"min"`
	Max     float64      `json:"max"`
	Points  []ScalePoint `json:"points"`
	Spans   []Span       `json:"spans"`
}
type ScalePoint struct {
	Value float64 `json:"value"`
	Label string  `json:"label"`
}

func (Flow) kind() string  { return "flow" }
func (Line) kind() string  { return "line" }
func (Bar) kind() string   { return "bar" }
func (Scale) kind() string { return "scale" }

// ValidationError lists what is wrong with a reply, one problem per entry,
// each naming the JSON path it applies to.
type ValidationError struct{ Problems []string }

func (e *ValidationError) Error() string { return strings.Join(e.Problems, "; ") }

// checker collects problems while walking a reply.
type checker struct{ problems []string }

func (c *checker) add(path, format string, args ...any) {
	if len(c.problems) < maxErrors {
		c.problems = append(c.problems, path+": "+fmt.Sprintf(format, args...))
	} else if len(c.problems) == maxErrors {
		c.problems = append(c.problems, "(more problems not listed)")
	}
}

func (c *checker) ok() bool { return len(c.problems) == 0 }

// Parse checks one raw model reply and returns the validated answer. The
// error, when there is one, is a *ValidationError.
func Parse(raw string) (*Reply, error) {
	c := &checker{}
	r := c.reply(raw)
	if !c.ok() {
		return nil, &ValidationError{Problems: c.problems}
	}
	return r, nil
}

// unfence removes one ```json … ``` wrapper around the whole reply, which
// some providers add even when asked for bare JSON.
func unfence(s string) string {
	s = strings.TrimSpace(s)
	if !strings.HasPrefix(s, "```") || !strings.HasSuffix(s, "```") || len(s) < 6 {
		return s
	}
	body := strings.TrimSuffix(s[3:], "```")
	first, rest, ok := strings.Cut(body, "\n")
	if !ok || (strings.TrimSpace(first) != "" && strings.TrimSpace(first) != "json") {
		return s
	}
	return strings.TrimSpace(rest)
}

func (c *checker) reply(raw string) *Reply {
	s := unfence(raw)
	if s == "" {
		c.add("$", "the reply is empty; it must be one JSON object")
		return nil
	}
	if !utf8.ValidString(s) {
		c.add("$", "the reply is not valid UTF-8")
		return nil
	}
	dec := json.NewDecoder(strings.NewReader(s))
	dec.UseNumber()
	var top any
	if err := dec.Decode(&top); err != nil {
		c.add("$", "not valid JSON (%s)", jsonProblem(err, s))
		return nil
	}
	if dec.More() {
		c.add("$", "there is text after the JSON object; send only the object")
		return nil
	}
	obj := c.object("$", top, []string{"core_idea", "explanation", "diagrams", "reading_on"})
	if obj == nil {
		return nil
	}
	r := &Reply{
		CoreIdea:    c.text("$.core_idea", obj["core_idea"], 1, MaxCoreIdea),
		Explanation: c.text("$.explanation", obj["explanation"], 1, MaxExplanation),
		ReadingOn:   c.text("$.reading_on", obj["reading_on"], 1, MaxReadingOn),
	}
	if strings.Contains(r.Explanation, "```diagram") {
		c.add("$.explanation", "contains a ```diagram block; put diagrams in the diagrams array instead")
	}
	if strings.HasPrefix(strings.TrimSpace(r.ReadingOn), "#") {
		c.add("$.reading_on", "must be plain sentences without a heading; the heading is added for you")
	}
	for i, d := range c.array("$.diagrams", obj["diagrams"], 0, MaxDiagrams) {
		if dg := c.diagram(fmt.Sprintf("$.diagrams[%d]", i), d); dg != nil {
			r.Diagrams = append(r.Diagrams, dg)
		}
	}
	return r
}

// jsonProblem describes a decoding error with the place it happened.
func jsonProblem(err error, s string) string {
	var syn *json.SyntaxError
	if errors.As(err, &syn) {
		return fmt.Sprintf("%s at character %d", syn.Error(), syn.Offset)
	}
	if errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF) {
		return fmt.Sprintf("the JSON ends early after %d characters; the reply was probably cut off", len(s))
	}
	var typ *json.UnmarshalTypeError
	if errors.As(err, &typ) {
		return typ.Error()
	}
	return err.Error()
}

func typeName(v any) string {
	switch v.(type) {
	case nil:
		return "null"
	case string:
		return "a string"
	case json.Number:
		return "a number"
	case bool:
		return "a boolean"
	case []any:
		return "an array"
	case map[string]any:
		return "an object"
	}
	return fmt.Sprintf("%T", v)
}

// object checks that v is an object with exactly the given keys.
func (c *checker) object(path string, v any, keys []string) map[string]any {
	m, ok := v.(map[string]any)
	if !ok {
		c.add(path, "must be an object, got %s", typeName(v))
		return nil
	}
	want := map[string]bool{}
	for _, k := range keys {
		want[k] = true
		if v, ok := m[k]; !ok {
			c.add(path, "missing required field %q", k)
		} else if v == nil {
			c.add(path+"."+k, "must not be null")
		}
	}
	var extra []string
	for k := range m {
		if !want[k] {
			extra = append(extra, k)
		}
	}
	sort.Strings(extra)
	for _, k := range extra {
		c.add(path, "unexpected field %q (allowed: %s)", k, strings.Join(keys, ", "))
	}
	return m
}

func (c *checker) text(path string, v any, min, max int) string {
	if v == nil {
		return "" // reported as missing (or null) by the caller's object check
	}
	s, ok := v.(string)
	if !ok {
		c.add(path, "must be a string, got %s", typeName(v))
		return ""
	}
	n := utf8.RuneCountInString(strings.TrimSpace(s))
	switch {
	case n < min && min == 1:
		c.add(path, "must not be empty")
	case n < min:
		c.add(path, "must have at least %d characters", min)
	case n > max:
		c.add(path, "has %d characters; the limit is %d", n, max)
	}
	return strings.TrimSpace(s)
}

func (c *checker) number(path string, v any) float64 {
	if v == nil {
		return 0 // reported as missing (or null) by the caller's object check
	}
	n, ok := v.(json.Number)
	if !ok {
		c.add(path, "must be a number, got %s", typeName(v))
		return 0
	}
	f, err := n.Float64()
	if err != nil || math.IsInf(f, 0) || math.IsNaN(f) || math.Abs(f) >= 1e15 {
		c.add(path, "must be a finite number below 1e15")
		return 0
	}
	return f
}

func (c *checker) array(path string, v any, min, max int) []any {
	a, ok := v.([]any)
	if !ok {
		if v != nil {
			c.add(path, "must be an array, got %s", typeName(v))
		}
		return nil
	}
	if len(a) < min {
		c.add(path, "needs at least %d items, got %d", min, len(a))
	}
	if len(a) > max {
		c.add(path, "allows at most %d items, got %d", max, len(a))
		a = a[:max]
	}
	return a
}

func (c *checker) diagram(path string, v any) Diagram {
	m, ok := v.(map[string]any)
	if !ok {
		c.add(path, "must be an object, got %s", typeName(v))
		return nil
	}
	t, _ := m["type"].(string)
	switch t {
	case "flow":
		return c.flow(path, m)
	case "line":
		return c.line(path, m)
	case "bar":
		return c.bar(path, m)
	case "scale":
		return c.scale(path, m)
	}
	c.add(path+".type", `must be one of "flow", "line", "bar", "scale"`)
	return nil
}

func (c *checker) flow(path string, v any) Diagram {
	m := c.object(path, v, []string{"type", "caption", "direction", "nodes", "edges"})
	d := Flow{Type: "flow", Caption: c.text(path+".caption", m["caption"], 0, MaxCaption)}
	switch dir := m["direction"]; dir {
	case "down", "right":
		d.Direction = dir.(string)
	default:
		c.add(path+".direction", `must be "down" or "right"`)
	}
	ids := map[string]bool{}
	for i, n := range c.array(path+".nodes", m["nodes"], 2, MaxNodes) {
		p := fmt.Sprintf("%s.nodes[%d]", path, i)
		nm := c.object(p, n, []string{"id", "label"})
		node := Node{ID: c.text(p+".id", nm["id"], 1, MaxID), Label: c.text(p+".label", nm["label"], 1, MaxLabel)}
		if node.ID != "" && ids[node.ID] {
			c.add(p+".id", "duplicate node id %q", node.ID)
		}
		ids[node.ID] = true
		d.Nodes = append(d.Nodes, node)
	}
	for i, e := range c.array(path+".edges", m["edges"], 1, MaxEdges) {
		p := fmt.Sprintf("%s.edges[%d]", path, i)
		em := c.object(p, e, []string{"from", "to", "label"})
		edge := Edge{From: c.text(p+".from", em["from"], 1, MaxID), To: c.text(p+".to", em["to"], 1, MaxID), Label: c.text(p+".label", em["label"], 0, MaxLabel)}
		for _, end := range []struct{ field, id string }{{"from", edge.From}, {"to", edge.To}} {
			if end.id != "" && !ids[end.id] {
				c.add(p+"."+end.field, "refers to node %q, which is not in nodes", end.id)
			}
		}
		if edge.From != "" && edge.From == edge.To {
			c.add(p, "an edge must connect two different nodes")
		}
		d.Edges = append(d.Edges, edge)
	}
	return d
}

func (c *checker) spans(path string, v any, inside func(float64) bool) []Span {
	var out []Span
	for i, s := range c.array(path, v, 0, MaxSpans) {
		p := fmt.Sprintf("%s[%d]", path, i)
		sm := c.object(p, s, []string{"from", "to", "label"})
		sp := Span{From: c.number(p+".from", sm["from"]), To: c.number(p+".to", sm["to"]), Label: c.text(p+".label", sm["label"], 0, MaxLabel)}
		if sp.From >= sp.To {
			c.add(p, "from must be less than to")
		}
		if inside != nil && (!inside(sp.From) || !inside(sp.To)) {
			c.add(p, "must lie between min and max")
		}
		out = append(out, sp)
	}
	return out
}

func (c *checker) line(path string, v any) Diagram {
	m := c.object(path, v, []string{"type", "caption", "x", "y", "series", "marks", "spans"})
	d := Line{Type: "line", Caption: c.text(path+".caption", m["caption"], 0, MaxCaption),
		X: c.text(path+".x", m["x"], 0, MaxLabel), Y: c.text(path+".y", m["y"], 0, MaxLabel)}
	for i, s := range c.array(path+".series", m["series"], 1, MaxSeries) {
		p := fmt.Sprintf("%s.series[%d]", path, i)
		sm := c.object(p, s, []string{"name", "points"})
		se := Series{Name: c.text(p+".name", sm["name"], 0, MaxLabel)}
		for j, pt := range c.array(p+".points", sm["points"], 2, MaxPoints) {
			pp := fmt.Sprintf("%s.points[%d]", p, j)
			xy, ok := pt.([]any)
			if !ok || len(xy) != 2 {
				c.add(pp, "must be a pair [x, y]")
				continue
			}
			se.Points = append(se.Points, [2]float64{c.number(pp+"[0]", xy[0]), c.number(pp+"[1]", xy[1])})
		}
		d.Series = append(d.Series, se)
	}
	for i, mk := range c.array(path+".marks", m["marks"], 0, MaxMarks) {
		p := fmt.Sprintf("%s.marks[%d]", path, i)
		mm := c.object(p, mk, []string{"x", "label"})
		d.Marks = append(d.Marks, Mark{X: c.number(p+".x", mm["x"]), Label: c.text(p+".label", mm["label"], 0, MaxLabel)})
	}
	d.Spans = c.spans(path+".spans", m["spans"], nil)
	return d
}

func (c *checker) bar(path string, v any) Diagram {
	m := c.object(path, v, []string{"type", "caption", "y", "bars"})
	d := Bar{Type: "bar", Caption: c.text(path+".caption", m["caption"], 0, MaxCaption), Y: c.text(path+".y", m["y"], 0, MaxLabel)}
	for i, b := range c.array(path+".bars", m["bars"], 1, MaxBars) {
		p := fmt.Sprintf("%s.bars[%d]", path, i)
		bm := c.object(p, b, []string{"label", "value"})
		d.Bars = append(d.Bars, BarItem{Label: c.text(p+".label", bm["label"], 1, MaxLabel), Value: c.number(p+".value", bm["value"])})
	}
	return d
}

func (c *checker) scale(path string, v any) Diagram {
	m := c.object(path, v, []string{"type", "caption", "min", "max", "points", "spans"})
	d := Scale{Type: "scale", Caption: c.text(path+".caption", m["caption"], 0, MaxCaption),
		Min: c.number(path+".min", m["min"]), Max: c.number(path+".max", m["max"])}
	if d.Max <= d.Min {
		c.add(path, "max must be greater than min")
	}
	inside := func(x float64) bool { return x >= d.Min && x <= d.Max }
	for i, pt := range c.array(path+".points", m["points"], 0, MaxScalePoints) {
		p := fmt.Sprintf("%s.points[%d]", path, i)
		pm := c.object(p, pt, []string{"value", "label"})
		sp := ScalePoint{Value: c.number(p+".value", pm["value"]), Label: c.text(p+".label", pm["label"], 0, MaxLabel)}
		if !inside(sp.Value) {
			c.add(p+".value", "must lie between min and max")
		}
		d.Points = append(d.Points, sp)
	}
	d.Spans = c.spans(path+".spans", m["spans"], inside)
	if len(d.Points) == 0 && len(d.Spans) == 0 {
		c.add(path, "needs at least one point or span")
	}
	return d
}

// Markdown renders a valid reply as the panel's Markdown: the core idea, the
// explanation, each diagram as a ```diagram block, then "## Reading on".
func (r *Reply) Markdown() string {
	var b strings.Builder
	b.WriteString(r.CoreIdea)
	b.WriteString("\n\n")
	b.WriteString(r.Explanation)
	for _, d := range r.Diagrams {
		js, _ := marshal(d)
		b.WriteString("\n\n```diagram\n")
		b.Write(js)
		b.WriteString("\n```")
	}
	b.WriteString("\n\n## Reading on\n\n")
	b.WriteString(r.ReadingOn)
	return b.String()
}

// JSON is the validated reply re-encoded compactly, with empty arrays as [].
func (r *Reply) JSON() json.RawMessage {
	out := *r
	if out.Diagrams == nil {
		out.Diagrams = []Diagram{}
	}
	b, _ := marshal(out)
	return b
}

// marshal encodes without escaping <, > and &, which are common in
// explanations of code and math.
func marshal(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}
