package answer

import (
	"encoding/json"
	"strings"
	"testing"
	"unicode/utf8"
)

const good = `{
  "core_idea": "A running total only grows when something new arrives.",
  "explanation": "Think of a jar of marbles: each new sign-up is one marble.\n\nWhen no marbles arrive, the jar stays the same height — that is the flat stretch.",
  "diagrams": [
    {"type":"flow","caption":"How a sign-up moves the total","direction":"down",
     "nodes":[{"id":"s","label":"New sign-up"},{"id":"t","label":"Running total"}],
     "edges":[{"from":"s","to":"t","label":"adds 1"}]},
    {"type":"scale","caption":"Weeks","min":0,"max":12,"points":[{"value":6,"label":"flat starts"}],"spans":[{"from":6,"to":9,"label":"flat"}]}
  ],
  "reading_on": "The next section turns this into code; watch for the variable called total."
}`

func TestParseValid(t *testing.T) {
	r, err := Parse(good)
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Diagrams) != 2 || r.Diagrams[0].kind() != "flow" || r.Diagrams[1].kind() != "scale" {
		t.Fatalf("diagrams %+v", r.Diagrams)
	}
	md := r.Markdown()
	for _, want := range []string{
		"A running total only grows when something new arrives.\n\nThink of a jar",
		"\n\n```diagram\n{\"type\":\"flow\",\"caption\":\"How a sign-up moves the total\",\"direction\":\"down\",",
		"```\n\n## Reading on\n\nThe next section",
	} {
		if !strings.Contains(md, want) {
			t.Errorf("markdown lacks %q:\n%s", want, md)
		}
	}
	var back map[string]any
	if err := json.Unmarshal(r.JSON(), &back); err != nil || len(back) != 4 {
		t.Fatalf("JSON() = %s (%v)", r.JSON(), err)
	}
	if strings.Contains(string(r.JSON()), `\u0026`) || strings.Contains(string(Schema), `\u003c`) {
		t.Fatal("HTML escaping leaked into the JSON")
	}
}

func TestParseFencedAndEmptyDiagrams(t *testing.T) {
	r, err := Parse("```json\n{\"core_idea\":\"x\",\"explanation\":\"y\",\"diagrams\":[],\"reading_on\":\"z\"}\n```")
	if err != nil {
		t.Fatal(err)
	}
	if string(r.JSON()) != `{"core_idea":"x","explanation":"y","diagrams":[],"reading_on":"z"}` {
		t.Fatalf("%s", r.JSON())
	}
	if r.Markdown() != "x\n\ny\n\n## Reading on\n\nz" {
		t.Fatalf("%q", r.Markdown())
	}
}

func TestParseProblems(t *testing.T) {
	base := func(diagrams string) string {
		return `{"core_idea":"x","explanation":"y","diagrams":[` + diagrams + `],"reading_on":"z"}`
	}
	cases := map[string]struct{ raw, want string }{
		"empty":       {"  ", "$: the reply is empty"},
		"prose":       {"Sure! Here is the answer.", "$: not valid JSON"},
		"cut off":     {`{"core_idea":"x","explanation":"the answer was cut`, "the reply was probably cut off"},
		"trailing":    {`{"core_idea":"x","explanation":"y","diagrams":[],"reading_on":"z"} thanks`, "text after the JSON object"},
		"array":       {`[1,2]`, "$: must be an object, got an array"},
		"missing":     {`{"core_idea":"x","explanation":"y","diagrams":[]}`, `$: missing required field "reading_on"`},
		"extra":       {`{"core_idea":"x","explanation":"y","diagrams":[],"reading_on":"z","quiz":"q"}`, `unexpected field "quiz"`},
		"null":        {`{"core_idea":null,"explanation":"y","diagrams":[],"reading_on":"z"}`, "$.core_idea: must not be null"},
		"wrong type":  {`{"core_idea":3,"explanation":"y","diagrams":[],"reading_on":"z"}`, "$.core_idea: must be a string, got a number"},
		"blank":       {`{"core_idea":"  ","explanation":"y","diagrams":[],"reading_on":"z"}`, "$.core_idea: must not be empty"},
		"too long":    {`{"core_idea":"` + strings.Repeat("é", MaxCoreIdea+1) + `","explanation":"y","diagrams":[],"reading_on":"z"}`, "has 401 characters; the limit is 400"},
		"inline dg":   {`{"core_idea":"x","explanation":"see ` + "```diagram" + `","diagrams":[],"reading_on":"z"}`, "put diagrams in the diagrams array"},
		"heading":     {`{"core_idea":"x","explanation":"y","diagrams":[],"reading_on":"## Reading on\nz"}`, "without a heading"},
		"3 diagrams":  {base(`{"type":"bar","caption":"","y":"","bars":[{"label":"a","value":1}]},{"type":"bar","caption":"","y":"","bars":[{"label":"a","value":1}]},{"type":"bar","caption":"","y":"","bars":[{"label":"a","value":1}]}`), "$.diagrams: allows at most 2 items, got 3"},
		"svg":         {base(`{"type":"svg"}`), `$.diagrams[0].type: must be one of`},
		"dangling":    {base(`{"type":"flow","caption":"","direction":"down","nodes":[{"id":"a","label":"A"},{"id":"b","label":"B"}],"edges":[{"from":"a","to":"c","label":""}]}`), `$.diagrams[0].edges[0].to: refers to node "c"`},
		"direction":   {base(`{"type":"flow","caption":"","direction":"up","nodes":[{"id":"a","label":"A"},{"id":"b","label":"B"}],"edges":[{"from":"a","to":"b","label":""}]}`), `.direction: must be "down" or "right"`},
		"one node":    {base(`{"type":"flow","caption":"","direction":"down","nodes":[{"id":"a","label":"A"}],"edges":[]}`), ".nodes: needs at least 2 items"},
		"bad point":   {base(`{"type":"line","caption":"","x":"","y":"","series":[{"name":"s","points":[[1,2],[3]]}],"marks":[],"spans":[]}`), ".series[0].points[1]: must be a pair [x, y]"},
		"scale range": {base(`{"type":"scale","caption":"","min":0,"max":10,"points":[{"value":11,"label":"x"}],"spans":[]}`), ".points[0].value: must lie between min and max"},
		"long label":  {base(`{"type":"bar","caption":"","y":"","bars":[{"label":"` + strings.Repeat("x", 61) + `","value":1}]}`), ".bars[0].label: has 61 characters; the limit is 60"},
		"string num":  {base(`{"type":"bar","caption":"","y":"","bars":[{"label":"a","value":"3"}]}`), ".bars[0].value: must be a number, got a string"},
	}
	for name, tc := range cases {
		_, err := Parse(tc.raw)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: error %v, want it to contain %q", name, err, tc.want)
		}
		if _, ok := err.(*ValidationError); err != nil && !ok {
			t.Errorf("%s: error type %T", name, err)
		}
	}
}

func TestProblemListIsBounded(t *testing.T) {
	_, err := Parse(`{"a":1,"b":2,"c":3,"d":4,"e":5,"f":6,"g":7,"h":8}`)
	p := err.(*ValidationError).Problems
	if len(p) != maxErrors+1 || p[maxErrors] != "(more problems not listed)" {
		t.Fatalf("%d problems: %v", len(p), p)
	}
}

func TestSchemaIsStrict(t *testing.T) {
	var s map[string]any
	if err := json.Unmarshal(Schema, &s); err != nil {
		t.Fatal(err)
	}
	// Every object in the schema lists all its properties as required and
	// forbids others, as strict structured outputs require.
	var walk func(path string, v any)
	walk = func(path string, v any) {
		switch x := v.(type) {
		case map[string]any:
			if x["type"] == "object" {
				props := x["properties"].(map[string]any)
				req := x["required"].([]any)
				if len(req) != len(props) || x["additionalProperties"] != false {
					t.Errorf("%s: required %v for %d properties", path, req, len(props))
				}
			}
			for k, c := range x {
				walk(path+"."+k, c)
			}
		case []any:
			for _, c := range x {
				walk(path+"[]", c)
			}
		}
	}
	walk("$", s)
}

// collect feeds raw to a Stream in pieces of the given size.
func collect(raw string, size int) string {
	var b strings.Builder
	s := NewStream(func(p string) { b.WriteString(p) })
	for i := 0; i < len(raw); i += size {
		s.Write(raw[i:min(i+size, len(raw))])
	}
	return b.String()
}

func TestStreamMatchesMarkdownText(t *testing.T) {
	r, _ := Parse(good)
	want := r.CoreIdea + "\n\n" + r.Explanation + "\n\n## Reading on\n\n" + r.ReadingOn
	for _, size := range []int{1, 2, 3, 7, 64, len(good)} {
		if got := collect(good, size); got != want {
			t.Fatalf("size %d:\n got %q\nwant %q", size, got, want)
		}
	}
}

func TestStreamEscapesAndRunes(t *testing.T) {
	raw := `{"core_idea":"√d\u2096 \ud83d\ude00 \"q\" a\\b\/c\n\tend","diagrams":[{"caption":"not text"}],"explanation":"é","reading_on":"x"}`
	want := "√dₖ 😀 \"q\" a\\b/c\n\tend\n\né\n\n## Reading on\n\nx"
	for size := 1; size <= 8; size++ {
		if got := collect(raw, size); got != want {
			t.Fatalf("size %d: got %q", size, got)
		}
	}
	// Every emitted piece is valid UTF-8 even when pieces split runes.
	s := NewStream(func(p string) {
		if !utf8.ValidString(p) || strings.ContainsRune(p, utf8.RuneError) {
			t.Fatalf("broken piece %q", p)
		}
	})
	for i := 0; i < len(raw); i++ {
		s.Write(raw[i : i+1])
	}
}

func TestStreamIgnoresFenceAndOtherFields(t *testing.T) {
	raw := "```json\n{\"reading_on\":\"later\",\"explanation\":\"body {with} [brackets], \\\"quotes\\\": yes\",\"core_idea\":\"idea\",\"diagrams\":[]}\n```"
	want := "## Reading on\n\nlater\n\nbody {with} [brackets], \"quotes\": yes\n\nidea"
	if got := collect(raw, 5); got != want {
		t.Fatalf("got %q", got)
	}
	if got := collect(`{"quiz":"no","core_idea":"yes"}`, 3); got != "yes" {
		t.Fatalf("got %q", got)
	}
	if got := collect(`{"core_idea":"bad \ud83d then"}`, 1); got != "bad \uFFFD then" {
		t.Fatalf("lone surrogate: %q", got)
	}
}
