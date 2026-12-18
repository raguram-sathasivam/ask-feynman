# Model comparison

Runs Ask Feynman's own task set on several models and records, per model:
**success**, **valid-JSON rate** (first try, and after at most one retry), **latency**
(first text and total) and **cost**. The latest table is in [RESULTS.md](RESULTS.md).

## The task set

`tasks.json` has 5 tasks, one or two per kind of selection the extension handles, each
exactly as the extension sends it, with the page around it:

| Task | Category | What is selected |
|---|---|---|
| `prose-cumulative-plateau` | prose | a claim about the flat part of a cumulative chart |
| `prose-attention-softmax` | prose | why attention scores go through a softmax |
| `code-js-debounce` | code | the inner function of a JavaScript `debounce` |
| `math-bayes` | math | Bayes' rule, with its TeX notation |
| `image-plateau-chart` | image | a screenshot crop of a cumulative chart with a plateau |

The image crop is in `images/` and is made by `make-images.mjs` (rerun it only if you
change it, since the PNG is kept so every run sends an identical image).

## What counts as success

A run succeeds when the model produces a reply that passes the backend's answer check
(after at most one retry) **and** that reply passes the task's checks:

- it mentions the key ideas listed for the task (each group in `must_mention` needs at
  least one of its terms in the core idea or explanation),
- it has no LaTeX (the prompt asks for readable Unicode math),
- the core idea is at most three sentences,
- the explanation stays under the word limit (450, or the task's `max_words`).

These are deliberately simple, deterministic checks: they catch replies that miss the
point or ignore the format rules, not subtle teaching quality.

## Running it

The runner talks to the **running backend container**, so the OpenRouter key stays
inside it. Rebuild the container first if the backend changed (`./scripts/install.sh`).

```bash
node eval/run.mjs                                   # both default models, all tasks
node eval/run.mjs --model z-ai/glm-5.3-flash        # one model
node eval/run.mjs --only math-bayes --only code-js-debounce
node eval/run.mjs --score eval/results/runs-<time>.jsonl   # re-score saved runs, no requests
```

The default models are `deepseek/deepseek-v4.1-flash` (the extension's model) and
`z-ai/glm-5.3-flash`. **Every run makes real, billed OpenRouter requests**: 5 tasks on
two models are estimated at about one cent at December 2026 prices. Requests run one at a time, so
the latencies don't disturb each other.

Each run writes `results/runs-<time>.jsonl` (one line per task and model, with every
attempt's tokens, cost, timings and validator errors) and `results/summary-<time>.md`,
and copies the summary to `RESULTS.md`. To test the runner without spending anything,
point it at the mock test container: `--container <name> --model test-vendor/configured-model`.
