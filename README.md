# Ask Feynman

Point at the exact thing you don't understand on a web page and get a direct,
Feynman-style explanation in Chrome's side panel.

- **Text:** highlight → right-click → **ask feynman** (or <kbd>⌥⇧E</kbd>).
- **Visuals:** right-click → **ask feynman: explain a region** (or <kbd>⌥⇧F</kbd>), then drag a box.
  Hold **Shift** while dragging first (or press **C** / click **Add context**) to add a
  second *context* crop, such as a legend or column header. **Esc** cancels and sends nothing.
- **Blocked pages** (chrome://, Web Store, PDF viewer): open the panel with the toolbar
  button and use **Paste text instead**.
- **Articles only:** before anything is paid for, a page check makes sure you're on an
  article (a blog post, docs page, paper…), not a shop or a feed. When it refuses, the
  panel offers **Explain anyway** and **Always allow this site**. **Site lists** in the panel
  edits which sites are always or never allowed.

The panel shows exactly what you selected at the top (long selections collapse), with
the page and section it came from, followed immediately by the explanation. The
explanation is written for the page you are reading: it uses what came earlier on the
page, draws a small diagram when a picture makes the point better, and ends with a short
**Reading on** note about where the idea comes up next. It does one job only: no chat,
quizzes, hints or model picker.

```
Chrome extension (MV3 service worker)
  → Chrome Native Messaging (stdio, length-prefixed JSON)
  → ~/.ask-feynman/bin/ask-feynman-host          (tiny Go launcher, transport only)
  → docker exec -i ask-feynman /app/ask-feynman native   (no TTY, fixed argv)
  → Go backend in Docker (owns prompt, model, key, HTTPS)
  → page check: https://openrouter.ai/api/alpha/decisions  model typesafe/jev-1.14
  → https://openrouter.ai/api/v1/chat/completions  model from compose.yaml (default deepseek/deepseek-v4.1-flash),
      reply = JSON that follows a schema, checked by the backend, retried once with the error if it fails
  → answer returned to the originating tab's side panel
```

Target: macOS, desktop Google Chrome 116+, and Docker (OrbStack or Docker Desktop).

---

## Install (about five minutes)

Prerequisites: Docker running (`docker info` works). Node 20+ is optional: it is
only needed to rebuild the extension, and a built copy is in `extension/dist`.
Go is **not** needed on the host, because the launcher is cross-compiled inside Docker.

```bash
cd /Users/raguramsathasivam/tech/learning/axiom/ask-feynman

# 1. Your key (git-ignored; readable only by you)
cp .env.example .env
chmod 600 .env
open -e .env            # set OPENROUTER_API_KEY=sk-or-v1-… (and optionally OPENROUTER_JEV_API_KEY) and save

# 2. Backend container, launcher, native-host registration, extension build
./scripts/install.sh
```

3. In Chrome open `chrome://extensions`, turn on **Developer mode**, click
   **Load unpacked**, and choose
   `/Users/raguramsathasivam/tech/learning/axiom/ask-feynman/extension/dist`.
   The card must show ID **`jnfhlcdlplodkbklpgdolciljcbldine`**. The ID comes from
   the fixed `key` in the manifest and stays the same across rebuilds.
4. Optional: pin the toolbar button and check the shortcuts at `chrome://extensions/shortcuts`.

`./scripts/status.sh` checks every link in the chain. It makes no paid request.

### What gets installed where

| What | Path | Notes |
|---|---|---|
| Extension build | `<project>/extension/dist` | Load unpacked. ID `jnfhlcdlplodkbklpgdolciljcbldine` |
| Native-host manifest | `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.askfeynman.host.json` | `allowed_origins` = only `chrome-extension://jnfhlcdlplodkbklpgdolciljcbldine/` |
| Launcher | `~/.ask-feynman/bin/ask-feynman-host` | Stable absolute path; ad-hoc signed Go binary |
| Launcher config | `~/.ask-feynman/bin/launcher.json` | Absolute docker CLI path, pinned `DOCKER_HOST`, container name. No secrets |
| Isolated docker CLI config | `~/.ask-feynman/docker-config/config.json` | `{}`; keeps the launcher independent of your docker contexts and plugins |
| Backend image / container | `ask-feynman-backend:local` / `ask-feynman` | Compose project `ask-feynman`, no published ports |
| OpenRouter key | `<project>/.env` (mode 600) | See below |

The launcher stores the absolute Docker CLI path and daemon socket that
`install.sh` resolved. It runs docker with a minimal fixed environment, so it works
when Chrome is started from Finder with a minimal `PATH`. Both `install.sh` and
`status.sh` test exactly that: `env -i HOME=… PATH=/usr/bin:/bin …`.
If you switch between OrbStack and Docker Desktop, rerun `./scripts/install.sh`.

## The OpenRouter key

- **Host side:** only in `<project>/.env` as `OPENROUTER_API_KEY=…`. That file is
  git-ignored and should be mode `600` (`status.sh` checks this).
- **Container side:** `compose.yaml` declares a Compose secret sourced from that
  variable. When the container is created, Compose writes it to
  `/run/secrets/openrouter_api_key`, a root-owned, read-only (0444) file. The backend runs as
  uid 65532, which can read the file but not change it.
- **Never placed in:** the image layers, build args, `compose.yaml`, the container
  environment (`docker inspect` doesn't show it), command-line arguments, browser storage or logs.
  `docker compose config` prints only the variable name. `e2e/verify-production.sh`
  checks all of this with a sentinel key.
- **Rotate:** edit `.env`, then run
  `docker compose up -d --force-recreate`.
  The backend rereads the file for every request, and recreating the container
  installs the new file.
- **Delete:** remove the line or the file (`rm .env`), then run
  `docker compose up -d --force-recreate` (or `docker compose down`). With no key,
  the panel shows "No OpenRouter key is set" and sends nothing upstream.

### The page-check key (optional)

`OPENROUTER_JEV_API_KEY` in the same `.env` is a **second OpenRouter key** (`sk-or-v1-…`),
used only for the page check. It's handled exactly like the main key: a Compose secret at
`/run/secrets/jev_api_key`, never in the image, environment, arguments or logs.

- It must be an OpenRouter key, not your TypeSafe key. To bill Jev to your own TypeSafe
  account, add the TypeSafe key under **BYOK** in OpenRouter's settings; it never goes in `.env`.
- A separate key lets you give the page check its own spending limit and revoke it alone.
- The line may be empty or missing. The page rules then decide alone, and `install.sh` and
  `status.sh` say so. If the key is rejected, every check falls back to the rules too.

One tradeoff: Compose can't inject an environment-sourced secret into a
`read_only` container, so the root filesystem is writable. Everything else is locked
down: non-root user, `cap_drop: ALL`, `no-new-privileges`, pids and memory
limits, no Docker socket, and no published ports.

## Everyday commands

Run these from `/Users/raguramsathasivam/tech/learning/axiom/ask-feynman`:

| Task | Command |
|---|---|
| Start backend | `docker compose up -d` |
| Stop backend | `docker compose stop` |
| Health check (free) | `./scripts/status.sh` |
| Backend logs | `docker logs ask-feynman` |
| Upgrade after pulling or editing source | `./scripts/install.sh`, then click ↻ on Ask Feynman in `chrome://extensions` |
| Rotate key | edit `.env`, then `docker compose up -d --force-recreate` |
| Remove local components | `./scripts/uninstall.sh` (container, image, launcher, native-host manifest) |
| Remove everything | `./scripts/uninstall.sh && rm .env`, then **Remove** the extension in `chrome://extensions` |

The container restarts with Docker (`restart: unless-stopped`).

---

## Two-minute smoke test

1. **Start:** `./scripts/status.sh`. Every line should be ✓, ending with
   `Round trip … "credentials":"present"`.
2. **Load:** make sure Ask Feynman is enabled in `chrome://extensions` with ID
   `jnfhlcdlplodkbklpgdolciljcbldine`.
3. **One sentence:** open any article, for example
   `https://en.wikipedia.org/wiki/Feynman_technique`. Highlight one sentence,
   right-click, and choose **ask feynman**.
   **Where the answer appears:** Chrome's side panel opens on the right of that tab.
   The top card, *You selected*, shows your exact sentence. Directly below it you
   see "Working out an explanation…", then the explanation, usually within 5–20 s.
   The page keeps its scroll position. The header chip says **Backend ready**.
   Under your sentence the panel names the page and section it came from. The answer
   uses that article's own terms and ends with a **Reading on** note about the next part.
4. **One chart region:** serve the fixture page and open it:
   ```bash
   python3 -m http.server -d fixtures 8765   # then open http://localhost:8765
   ```
   Scroll to **Chart**, right-click on the page, and choose **ask feynman: explain a region**.
   The page freezes with a blue outline and a toolbar. **Shift-drag** around the legend
   (an orange dashed *Context* box appears), then drag around the flat part of the blue
   line between weeks 6 and 9. The side panel shows the **Target** and **Context**
   crops, then the explanation. A good answer says the recorded cumulative total stayed
   constant over that interval, so there was no net increase there, and does
   **not** invent a business reason for the plateau.

### If something fails

| Panel says / symptom | Fix |
|---|---|
| **Docker is not running** | Start OrbStack or Docker Desktop, then click **Try again** |
| **Backend container is stopped / does not exist** | `docker compose up -d` in the project folder, then **Try again** |
| **Native host is not registered** | `./scripts/install.sh`, then reload the extension |
| **Extension ID does not match** | Load `extension/dist` (not a copy elsewhere); the ID must be `jnfhlcdlplodkbklpgdolciljcbldine` |
| **No OpenRouter key is set** / **rejected the key** | Fix `.env`, then `docker compose up -d --force-recreate` |
| **Not enough credits / Rate limited / model unavailable** | Shown as returned by OpenRouter; your selection is kept. Click **Try again** when ready |
| **This page cannot be captured** | Chrome blocks capture there; use **Paste text instead** |
| **Blank frame warning** while selecting video | Protected (DRM) video captures as black and cannot be explained |
| Region menu does nothing | Start it from the page (right-click or ⌥⇧F). The panel button only works after one of those on the same page |
| No panel at all | `chrome://extensions` → Ask Feynman → **Errors**, or **Inspect views: service worker** → Console |

Deeper diagnosis: `./scripts/status.sh` pinpoints the broken link. Launcher errors
go to Chrome's stderr. To see them, quit Chrome and run
`/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome --enable-logging=stderr`.

---

## How it behaves

- **Teaching instruction:** one file,
  [`backend/internal/feynman/feynman_instruction.go`](backend/internal/feynman/feynman_instruction.go).
  `SystemPrompt` is sent verbatim as the system message for every text and image request,
  and callers can't override it. It joins four constants:
  - `Instruction`: the teaching instruction, unchanged.
  - `PageContext`: how to use the page around the selection.
  - `ReadingOn`: the closing section.
  - `Visuals`: the only diagram format the panel can draw.
- **Page check:** runs before every page selection (text or region) is explained; pasted
  text is never checked. In order:
  1. **Site lists** (`extension/src/shared/gate.ts`, edited on the **Site lists** page and
     stored in `chrome.storage.local`). "Never" refuses on the spot, with no backend call;
     "always" skips the check. Defaults: shops and social sites are never allowed, except
     `x.com/*/article/*` (X Articles) and `linkedin.com/pulse/*`; Medium, Substack, dev.to,
     Hashnode, GitHub Pages, arXiv, MDN and Wikipedia are always allowed. The more
     specific entry wins.
  2. **A verdict already given for that address** in this browser session.
  3. **The decision model.** The backend asks `typesafe/jev-1.14` one question (article,
     shop, feed or other). It sends the title, address, page measurements (counts and
     metadata labels such as `og:type` and JSON-LD types) and the first 1,500 characters
     of the main text, and waits at most 3 s. It refuses only when the model is **≥ 70%
     sure** the page is not an article. When unsure, it explains.
  4. **Page rules** decide when the model can't answer (no key, timeout, error). They
     refuse only clear shops (`Product` markup, or prices with buy buttons) and feeds.
  The answer's footer says how the check decided. The backend logs only the verdict.
- **Page context** (`extension/src/content/page.ts`) goes with every page selection.
  Pasted text has none.
  - **Where you are:** the tab's title and address (origin and path only; query strings
    and `#fragments` are dropped) and the heading path down to the selection.
  - **What you read:** up to 6,000 characters of page text *before* the selection and
    2,000 *after* it, nearest first, from the page's `article`/`main` (or body).
    Navigation, sidebars, footers and hidden text are skipped. For text, the paragraph
    holding the selection is sent once as local context, not repeated. For a region, the
    text above and below the box is used, and text beside or inside it is not.
  - The panel shows the page and section path, and how many words of page text were sent.
- **Structured answers:** every reply must be one JSON object that follows the answer
  schema (`backend/internal/answer`):
  `{"core_idea": "…", "explanation": "Markdown…", "diagrams": [0–2 diagrams], "reading_on": "…"}`.
  - The request sends the schema as `response_format` (`json_schema`, strict) with
    `provider.require_parameters`, so OpenRouter only routes to providers that support it.
  - The backend **checks every reply** itself, whatever the provider claims: valid JSON,
    exactly these fields, non-empty text within limits (core idea ≤ 400 characters,
    explanation ≤ 12,000, reading on ≤ 1,200), and diagrams that the panel can draw
    (known type, node ids that exist, point counts, ranges). A reply cut off at the output
    limit fails too.
  - When a reply fails, the backend asks **once more**, sending back the rejected reply
    and the validator's exact problems (for example
    `$.diagrams[0].edges[1].to: refers to node "c", which is not in nodes`). The panel
    says it is asking again. If the second reply also fails, the panel shows
    "The answer did not follow the format" and nothing else; there is never a third request.
  - The panel shows **Valid JSON** (or **Valid JSON after 1 retry**) under each answer,
    and **Show JSON** reveals the validated reply.
- **Diagrams:** a reply may carry diagrams in one of four fixed JSON shapes: `flow` (boxes
  and arrows), `line`, `bar`, or `scale` (a number line). They are checked by the backend,
  then `extension/src/shared/diagram.ts` parses them strictly again and draws SVG at the
  panel's width, in light and dark, with a caption and a screen-reader description.
  Model output is never drawn as SVG or HTML. Markdown tables are rendered too.
- **Text capture** (`extension/src/content/extract.ts`) is injected only into the frame
  you right-clicked:
  - The exact selection is the *target*. Up to 1,200 characters on each side from the
    enclosing paragraph, list item or code block are sent separately as local *context*.
    The wider page is page context (above). A long article is never sent whole.
  - Code keeps its indentation and line breaks, and the language comes from `language-*` classes.
  - KaTeX, MathJax v2/v3 and MathML are read as their TeX or MathML notation exactly once,
    without duplicating the visual text. A term selected inside an expression stays the
    target, and the whole expression is sent as context.
  - If injection isn't allowed (for example a cross-origin frame), Chrome's own
    selection text is used instead.
- **Region capture:**
  - Waits for the side panel's resize to settle, then captures the visible tab once and
    shows it as a **frozen** image inside an extension-origin iframe that page scripts
    can't read.
  - The tab's identity and active state are checked before and after capture.
  - Crops are cut inside that iframe, scaled to ≤1600 px and ≤1.5 MB, and only the
    crops go to the service worker and backend. The full snapshot is never stored or sent.
  - DPR, browser zoom, scroll position and resizes all reduce to one ratio measured from
    the captured bitmap.
- **Requests:**
  - One paid request per explicit action. Reopening the panel, switching tabs or
    reconnecting Docker never sends one. A dropped connection is reported as an error
    and never retried automatically; **Try again** is always your click.
  - Results are keyed by tab and request ID, so an older answer is discarded if a newer
    selection exists.
  - **Cancel** aborts the upstream request.
- **Backend limits:**
  - Input: strict typed protocol (status / explain / cancel); unknown fields are rejected;
    frames are capped at 8 MB.
  - Text: target ≤ 8,000 characters, local context ≤ 2,000 per side.
  - Page context: title ≤ 300, http(s) address only, ≤ 6 headings, ≤ 6,000 characters
    before and ≤ 2,000 after.
  - Images: PNG or JPEG only, ≤ 1.5 MB and ≤ 2048 px per side, verified by decoding.
  - Page check: excerpt ≤ 1,500 characters; signals are bounded numbers and short labels.
  - Output and timing: answers stream (`stream: true`); `max_tokens` 8000 (thinking included),
    90 s timeout per attempt, at most 2 attempts, 8 MB stream cap, 2 MB response cap,
    40,000-character reply cap under Chrome's 1 MB message limit, at most 3 concurrent requests.
  - Redirects are never followed, so the `Authorization` header can't leak.
  - There is no proxying, file access, shell or custom URL.
- **Model:** set in one place, `OPENROUTER_MODEL` in `compose.yaml` (default
  `deepseek/deepseek-v4.1-flash`). To switch, change it to any id from openrouter.ai/models
  (for example `anthropic/claude-sonnet-5.5`) and run `docker compose up -d`; the container is
  recreated with the new setting, and neither the image nor the extension needs rebuilding.
  - The backend reads it once at startup. A value that isn't an OpenRouter id (`vendor/model`)
    is ignored with a log line, and the default is used, so a typo can't send arbitrary text.
  - Every request uses that one model, with no fallback models, low reasoning effort (the
    reasoning itself is never returned) and no `temperature`, which some models reject.
  - The panel shows the model under each answer and in the "Backend ready" chip's tooltip,
    and says so if OpenRouter reports a different one.
  - The page check's model (`typesafe/jev-1.14`) is separate and stays fixed.
- **Streaming:** the answer appears in the panel as it is written, even though the model
  writes JSON. The backend reads the reply as it arrives and passes on only the decoded
  text of `core_idea`, `explanation` and `reading_on`
  (`backend/internal/answer/stream.go`), never raw JSON. It forwards new text at most every
  80 ms as `delta` messages, and the service worker saves it at most every 150 ms. A
  `retry` message voids the text so far. The final `result` carries the whole validated
  answer, with its diagrams, the JSON and the number of attempts. The answer stays
  `aria-busy` until it is done, so screen readers read it once, complete. Cancel works
  mid-answer. If the stream breaks half-way, the panel shows an error rather than a half answer.
- **Model comparison:** `eval/` holds a 5-task set (prose, code, math and a screenshot
  crop) and a runner that answers it with several models through the running container
  and records success, valid-JSON rate, latency and cost. See [eval/README.md](eval/README.md);
  the latest table is in [eval/RESULTS.md](eval/RESULTS.md).
- **Rendering:** model output goes through a small Markdown renderer that builds
  DOM nodes with `textContent`, and diagrams are SVG built with `createElementNS`. No
  `innerHTML` is used anywhere, links are not clickable, and selected code is never executed.
- **Extension permissions:**
  - `activeTab`, `contextMenus`, `nativeMessaging`, `scripting`, `sidePanel`, `storage`,
    and **no host permissions**.
  - The extension CSP sets `connect-src 'none'`, so no extension context can make a
    network request at all.
  - Per-tab state lives in `chrome.storage.session` (memory only).

## Development and tests

```bash
make unit          # Go vet + unit tests; TypeScript typecheck + Vitest (extraction, page context, page check, crops, markdown, diagrams, controller)
make integration   # framed round trips: production launcher → docker exec → Go backend (mock upstream)
make verify        # extension/dist static checks + production container checks
make e2e           # Chromium + extension + launcher + container, driven by Playwright
make test          # all of the above
```

All tests use fake keys:
- The integration and E2E backends are built with `-tags mockupstream` and run with
  `network_mode: none`, so they can't reach OpenRouter. The production image contains
  no mock code (checked).
- E2E uses a throwaway Chromium profile with the native host registered inside that
  profile, so your Chrome and `~/.ask-feynman` are untouched.
- E2E loads `extension/dist-test`: the same code plus test hooks and `<all_urls>`. Headless
  automation can't perform the real right-click that grants `activeTab`. Never load that
  build for daily use.

Project layout:

```
backend/                Go module (Dockerfile builds runtime image + macOS launcher)
  internal/feynman/     the teaching instruction (one file)
  internal/protocol/    typed messages + validation
  internal/answer/      answer JSON schema, reply check, Markdown conversion, streaming reader
  internal/openrouter/  fixed endpoint/model, request construction, one retry, error mapping
  internal/gate/        page check: one Decisions API question, falls back to page rules
  internal/host/        native session dispatcher (status/explain/cancel)
  internal/launcher/    launcher logic (Docker diagnosis, fixed argv)
  internal/mockupstream test-only fake OpenRouter
  integration/          framed round-trip tests through the real launcher + container
extension/              MV3 extension (TypeScript, esbuild) → extension/dist
fixtures/               offline fixture page (prose, code, KaTeX, MathML, SVG, canvas chart, iframe, animation)
e2e/                    Playwright end-to-end run + production container checks
eval/                   task set, image crops, model-comparison runner and results
scripts/                install.sh, status.sh, uninstall.sh
compose.yaml            production backend      compose.test.yaml   mock backend for tests
```
