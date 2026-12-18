# Ask Feynman: model comparison

Run 2026-12-18 19:27 UTC on 5 tasks (2 prose, 1 code, 1 math, 1 image). Every reply must be JSON that follows the answer schema; a reply that fails the check is retried once with the validator's error message.

| Model | Success | Valid JSON, first try | Valid JSON, after ≤1 retry | Retries | First text, median | Total, median | Total, p90 | Cost, all tasks | Cost per task |
|---|---|---|---|---|---|---|---|---|---|
| `deepseek/deepseek-v4.1-flash` | 5/5 (100%) | 4/5 (80%) | 5/5 (100%) | 1 | 14.0 s | 16.4 s | 20.1 s | $0.0103 | $0.00205 |
| `z-ai/glm-5.3-flash` | 5/5 (100%) | 5/5 (100%) | 5/5 (100%) | 0 | 0.9 s | 4.2 s | 5.5 s | $0.00217 | $0.00043 |

**Definitions.** *Success*: a valid reply (after at most one retry) that also passes the task's checks — it mentions the key ideas listed in `tasks.json`, has no LaTeX, keeps the core idea to at most three sentences, and keeps the explanation under the word limit (450 unless the task sets one). *Valid JSON*: the reply parsed and passed the backend's answer check (`backend/internal/answer`). *First text*: time until the first readable words reached the panel. *Total*: time until the final, validated answer, retry included. *Cost*: as reported by OpenRouter for every attempt, retries included. Latency was measured from inside the backend container, one request at a time.

## Per task

| Task | Category | `deepseek/deepseek-v4.1-flash` | `z-ai/glm-5.3-flash` |
|---|---|---|---|
| prose-cumulative-plateau | prose | ✅ 19.1 s | ✅ 5.5 s |
| prose-attention-softmax | prose | ✅ 6.6 s | ✅ 3.2 s |
| code-js-debounce | code | ✅ 20.1 s | ✅ 5.5 s |
| math-bayes | math | ✅ 16.4 s | ✅ 4.2 s |
| image-plateau-chart | image | ✅ (after retry) 12.2 s | ✅ 3.0 s |

## Replies that failed the answer check

- `deepseek/deepseek-v4.1-flash` · image-plateau-chart · attempt 1: $.diagrams[0].nodes: needs at least 2 items, got 0; $.diagrams[0].edges: needs at least 1 items, got 0; $.diagrams[1].series: needs at least 1 items, got 0
