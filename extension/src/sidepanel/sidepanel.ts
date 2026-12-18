// Side panel for one tab. It renders that tab's state from storage.session
// (written by the service worker) and sends explicit user actions back.
// Opening, closing or re-rendering the panel never starts a request.

import { renderMarkdown } from '../shared/markdown';
import { texBody, texToText } from '../shared/mathtext';
import {
  BACKEND_KEY,
  LIMITS,
  tabKey,
  type BackendStatus,
  type GateVerdict,
  type ImageCrop,
  type PageContext,
  type PanelRequest,
  type StoredSelection,
  type TabState,
} from '../shared/protocol';
import { guidanceFor } from './problems';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const ui = {
  backend: $('backend'),
  source: $('source'),
  sourceKind: $('source-kind'),
  preview: $('preview'),
  toggle: $<HTMLButtonElement>('toggle'),
  sourceNote: $('source-note'),
  sourcePage: $('source-page'),
  answer: $('answer'),
  loading: $('loading'),
  loadingText: $('loading-text'),
  cancel: $<HTMLButtonElement>('cancel'),
  body: $('body'),
  problem: $('problem'),
  problemTitle: $('problem-title'),
  problemMessage: $('problem-message'),
  problemSteps: $('problem-steps'),
  retry: $<HTMLButtonElement>('retry'),
  override: $('override'),
  anyway: $<HTMLButtonElement>('anyway'),
  allowSite: $<HTMLButtonElement>('allow-site'),
  meta: $('meta'),
  json: $<HTMLDetailsElement>('json'),
  jsonText: $('json-text'),
  region: $<HTMLButtonElement>('region'),
  lists: $<HTMLButtonElement>('lists'),
  manual: $<HTMLDetailsElement>('manual'),
  manualText: $<HTMLTextAreaElement>('manual-text'),
  manualGo: $<HTMLButtonElement>('manual-go'),
  manualClear: $<HTMLButtonElement>('manual-clear'),
  manualError: $('manual-error'),
};

let tabId = -1;
let renderedRequest = '';
let shown: TabState | null = null;
let answerWidth = 0;
let configuredModel = ''; // as the backend reports it (OPENROUTER_MODEL in compose.yaml)

function send(msg: PanelRequest): Promise<{ ok: boolean; message?: string } | undefined> {
  return chrome.runtime.sendMessage(msg).catch(() => undefined);
}

// ---------- rendering ----------

function renderSource(sel: StoredSelection, sent: boolean) {
  ui.preview.replaceChildren();
  let long = false;
  if (sel.kind === 'text') {
    const t = sel.text;
    ui.sourceKind.textContent = t.format === 'code' ? `Code${t.language ? ` · ${t.language}` : ''}` : t.format === 'math' ? 'Math' : 'Text';
    if (t.format === 'code') {
      const pre = document.createElement('pre');
      pre.tabIndex = 0;
      pre.textContent = t.target;
      ui.preview.appendChild(pre);
    } else {
      const q = document.createElement('blockquote');
      q.className = t.format === 'math' ? 'quote math' : 'quote';
      // Math on the page reaches us as TeX (that is what the model gets); show it as symbols.
      q.textContent = texToText(t.target);
      ui.preview.appendChild(q);
    }
    if (t.notation) {
      const p = document.createElement('p');
      p.className = 'note';
      // The notation is bare TeX (or MathML text, which passes through unchanged).
      p.textContent = `In the expression: ${texBody(t.notation)}`;
      ui.preview.appendChild(p);
    }
    long = t.target.split('\n').length > 7 || t.target.length > 500;
  } else {
    ui.sourceKind.textContent = sel.context ? 'Region + context' : 'Region';
    const fig = (crop: ImageCrop, label: string, cls: string) => {
      const f = document.createElement('figure');
      f.className = cls;
      const img = document.createElement('img');
      img.src = `data:${crop.mime};base64,${crop.data}`;
      img.alt = label;
      img.width = crop.width;
      img.height = crop.height;
      const cap = document.createElement('figcaption');
      cap.textContent = `${label} · ${crop.width}×${crop.height}`;
      f.append(img, cap);
      return f;
    };
    ui.preview.appendChild(fig(sel.target, 'Target', 'target'));
    if (sel.context) ui.preview.appendChild(fig(sel.context, 'Context', 'context'));
    // Approximate displayed height at the panel's width (images never upscale).
    const shown = (c: ImageCrop) => c.height * Math.min(1, (ui.preview.clientWidth || 320) / c.width);
    long = shown(sel.target) + (sel.context ? shown(sel.context) : 0) > 260;
  }
  renderPage(sel.page, sent);
  const notes: string[] = [];
  if (sel.truncated) notes.push(`Only the first ${LIMITS.targetChars.toLocaleString()} characters were sent.`);
  if (sel.source === 'menu') notes.push("Read from Chrome's selection text; line breaks may be lost.");
  ui.sourceNote.textContent = notes.join(' ');
  ui.sourceNote.hidden = notes.length === 0;
  setCollapsed(long);
  ui.toggle.hidden = !long;
  ui.source.hidden = false;
}

/** Where the selection came from, and how much of the page went with it. */
function renderPage(page: PageContext | undefined, sent: boolean) {
  const p = ui.sourcePage;
  p.replaceChildren();
  if (!page?.title && !page?.trail?.length) {
    p.hidden = true;
    return;
  }
  const where = document.createElement('span');
  where.className = 'where';
  where.textContent = [page.title, ...(page.trail ?? [])].filter(Boolean).join(' › ');
  p.appendChild(where);
  const words = (s?: string) => (s ? s.split(/\s+/).filter(Boolean).length : 0);
  const [before, after] = [words(page.earlier), words(page.later)];
  if (sent && (before || after)) {
    const note = document.createElement('span');
    note.className = 'sent';
    note.textContent = `Page text sent with it: ${before.toLocaleString()} words before, ${after.toLocaleString()} after.`;
    p.appendChild(note);
  }
  p.hidden = false;
}

function setCollapsed(collapsed: boolean) {
  ui.preview.classList.toggle('collapsed', collapsed);
  ui.toggle.setAttribute('aria-expanded', String(!collapsed));
  ui.toggle.textContent = collapsed ? 'Show all' : 'Collapse';
}

function renderProblem(code: string, message: string, canRetry: boolean) {
  const g = guidanceFor(code);
  ui.problemTitle.textContent = g.title;
  ui.problemMessage.textContent = message;
  ui.problemSteps.replaceChildren(
    ...g.steps.map((s) => {
      const li = document.createElement('li');
      li.textContent = s;
      return li;
    }),
  );
  ui.retry.hidden = !(g.retry && canRetry);
  ui.override.hidden = !(code === 'not_an_article' && canRetry);
  // There is no site to allow when the page had no web address.
  ui.allowSite.hidden = !shown?.selection?.page?.url;
  ui.anyway.disabled = ui.allowSite.disabled = false;
  ui.problem.hidden = false;
  if (['capture_blocked', 'no_selection'].includes(code)) ui.manual.open = true;
}

function renderAnswer(answer: string, partial = false) {
  answerWidth = ui.body.clientWidth;
  ui.body.replaceChildren(renderMarkdown(document, answer, { width: answerWidth || 320, partial }));
}

/** The answer so far, while it is being written. Screen readers wait: #answer is aria-busy until it is done. */
function renderStreaming(answer: string) {
  ui.loadingText.textContent = shown?.retried ? 'Writing (second try)…' : 'Writing…';
  renderAnswer(answer, true);
}

/** The first reply failed the answer check; its text is gone and a second one is on the way. */
function showRetrying() {
  ui.body.replaceChildren();
  ui.loadingText.textContent = 'The reply did not match the answer format. Asking again…';
}

const KIND_NAMES: Record<string, string> = {
  article: 'an article',
  product_or_shop: 'a shop or product page',
  feed_or_social: 'a feed or social page',
  other: 'not an article',
  unsure: 'unclear',
};

/** One line on how the page check let this answer through. */
function gateNote(g: GateVerdict | undefined): string {
  if (!g) return '';
  if (g.by === 'you') return 'Page check skipped: you chose to explain it.';
  if (g.by === 'list') return g.pattern ? `Page check skipped: ${g.pattern} is on your "always" list.` : 'Page check skipped: this site is on your "always" list.';
  const what = KIND_NAMES[g.kind] ?? g.kind;
  if (g.by === 'model') return `Page check: ${what} (${Math.round((g.probability ?? 0) * 100)}%).`;
  return `Page check by page rules: ${what}.`;
}

function render(state: TabState | null) {
  shown = state;
  if (!state) {
    ui.source.hidden = true;
    ui.answer.hidden = true;
    renderedRequest = '';
    return;
  }
  // A streamed answer re-renders as it grows; everything else once per request and status.
  const key = `${state.requestId}:${state.status}`;
  if (key === renderedRequest) {
    if (state.status === 'pending') {
      if (state.answer) renderStreaming(state.answer);
      else if (state.retried) showRetrying();
    }
    return;
  }
  renderedRequest = key;

  // A page the page check refused sent nothing, so its surroundings were not sent either.
  if (state.selection) renderSource(state.selection, state.error?.code !== 'not_an_article');
  else ui.source.hidden = true;

  ui.answer.hidden = false;
  ui.loading.hidden = state.status !== 'pending';
  ui.loadingText.textContent = 'Working out an explanation…';
  ui.answer.setAttribute('aria-busy', String(state.status === 'pending'));
  ui.body.replaceChildren();
  ui.problem.hidden = true;
  ui.override.hidden = true;
  ui.meta.hidden = true;
  ui.meta.className = 'meta';
  ui.json.hidden = true;
  ui.json.open = false;

  switch (state.status) {
    case 'pending':
      ui.cancel.disabled = false;
      if (state.answer) renderStreaming(state.answer);
      else if (state.retried) showRetrying();
      break;
    case 'done': {
      renderAnswer(state.answer ?? '');
      const notes: string[] = [];
      if (state.model) notes.push(`Model: ${state.model}`);
      const gate = gateNote(state.gate);
      if (gate) notes.push(gate);
      if (state.truncated) notes.push('The answer was cut off at the length limit.');
      // An alias such as "~vendor/model-latest" resolves to a dated model, so it cannot be compared.
      if (state.model && configuredModel && !configuredModel.startsWith('~') && !state.model.startsWith(configuredModel)) {
        notes.push(`Note: OpenRouter reported a different model than ${configuredModel}.`);
        ui.meta.classList.add('warn');
      }
      ui.meta.replaceChildren();
      if (state.attempts) {
        const chip = document.createElement('span');
        chip.className = state.attempts > 1 ? 'chip retried' : 'chip';
        chip.textContent = state.attempts > 1 ? 'Valid JSON after 1 retry' : 'Valid JSON';
        ui.meta.append(chip, notes.length ? ' · ' : '');
      }
      ui.meta.append(notes.join(' · '));
      ui.meta.hidden = notes.length === 0 && !state.attempts;
      if (state.json) {
        ui.jsonText.textContent = state.json;
        ui.json.hidden = false;
      }
      break;
    }
    case 'cancelled':
      renderProblem('cancelled', 'You cancelled this explanation.', !!state.selection);
      ui.problemTitle.textContent = 'Cancelled';
      ui.problemSteps.replaceChildren();
      ui.retry.hidden = !state.selection;
      break;
    case 'error':
      renderProblem(state.error?.code ?? 'internal', state.error?.message ?? 'Unknown problem.', !!state.selection);
      break;
  }
}

function renderBackend(b: BackendStatus | undefined) {
  const chip = ui.backend;
  chip.className = 'chip';
  if (b?.model) configuredModel = b.model;
  if (!b || b.state === 'checking') {
    chip.textContent = 'Checking backend…';
    return;
  }
  if (b.state === 'ok' && b.credentials === 'present') {
    chip.textContent = 'Backend ready';
    chip.classList.add('ok');
    chip.title = [b.model ? `Model: ${b.model}` : '', b.gateKey === 'missing' ? 'No page-check key (OPENROUTER_JEV_API_KEY): page rules decide alone.' : '']
      .filter(Boolean)
      .join('\n');
  } else if (b.state === 'ok') {
    chip.textContent = 'Key missing';
    chip.classList.add('warn');
    chip.title = 'Add OPENROUTER_API_KEY to .env, then docker compose up -d --force-recreate';
  } else {
    chip.textContent = guidanceFor(b.error?.code ?? '').title;
    chip.classList.add('bad');
    chip.title = b.error?.message ?? '';
  }
}

// ---------- manual input ----------

function showManualError(msg: string) {
  ui.manualError.textContent = msg;
  ui.manualError.hidden = !msg;
}

function clearManual() {
  ui.manualText.value = '';
  showManualError('');
}

async function submitManual() {
  const text = ui.manualText.value;
  if (!text.trim()) return showManualError('Paste some text first.');
  const looksLikeCode = /^( {2,}|\t)\S/m.test(text) || /[;{}]\s*$/m.test(text);
  const r = await send({ type: 'manual-explain', tabId, selection: { kind: 'text', text: { target: text, format: looksLikeCode ? 'code' : 'prose' } } });
  if (!r?.ok) return showManualError(r?.message ?? 'Could not send the text.');
  clearManual();
  ui.manual.open = false;
}

// ---------- wiring ----------

async function resolveTab(): Promise<number> {
  const fromUrl = Number(new URLSearchParams(location.search).get('tab'));
  if (Number.isInteger(fromUrl) && fromUrl >= 0) return fromUrl;
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  return active?.id ?? -1;
}

async function main() {
  tabId = await resolveTab();

  ui.toggle.addEventListener('click', () => setCollapsed(ui.toggle.getAttribute('aria-expanded') === 'true'));
  ui.cancel.addEventListener('click', () => {
    ui.cancel.disabled = true;
    void send({ type: 'cancel', tabId });
  });
  ui.retry.addEventListener('click', () => {
    ui.retry.hidden = true;
    void send({ type: 'retry', tabId });
  });
  const override = (remember: boolean) => {
    ui.anyway.disabled = ui.allowSite.disabled = true;
    void send({ type: 'page-override', tabId, remember });
  };
  ui.anyway.addEventListener('click', () => override(false));
  ui.allowSite.addEventListener('click', () => override(true));
  ui.lists.addEventListener('click', () => void chrome.runtime.openOptionsPage());
  ui.region.addEventListener('click', async () => {
    const r = await send({ type: 'start-region', tabId });
    if (!r?.ok) ui.region.blur();
  });
  ui.manualGo.addEventListener('click', () => void submitManual());
  ui.manualClear.addEventListener('click', clearManual);
  ui.manualText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submitManual();
  });

  const key = tabKey(tabId);
  const initial = await chrome.storage.session.get([key, BACKEND_KEY]);
  render((initial[key] as TabState | undefined) ?? null);
  renderBackend(initial[BACKEND_KEY] as BackendStatus | undefined);
  chrome.storage.session.onChanged.addListener((changes) => {
    if (changes[key]) render((changes[key].newValue as TabState | undefined) ?? null);
    if (changes[BACKEND_KEY]) renderBackend(changes[BACKEND_KEY].newValue as BackendStatus | undefined);
  });
  // Diagrams are drawn for the panel's width; redraw them when it changes.
  let resizeTimer = 0;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (shown?.status === 'done' && Math.abs(ui.body.clientWidth - answerWidth) > 8) renderAnswer(shown.answer ?? '');
    }, 120);
  }).observe(ui.body);
  // A free status probe; never an explanation.
  void send({ type: 'check-backend' });
}

void main();
