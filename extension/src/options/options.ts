// Edits the never/always site lists kept in chrome.storage.local. Entries
// that cannot match anything are reported, not saved.

import { cleanPattern, DEFAULT_LISTS, LISTS_KEY, readLists, type SiteLists } from '../shared/gate';

const never = document.getElementById('never') as HTMLTextAreaElement;
const always = document.getElementById('always') as HTMLTextAreaElement;
const status = document.getElementById('status') as HTMLSpanElement;

function show(lists: SiteLists) {
  never.value = lists.never.join('\n');
  always.value = lists.always.join('\n');
}

function say(text: string, cls: '' | 'ok' | 'bad' = '') {
  status.textContent = text;
  status.className = cls;
}

function parse(text: string): { ok: string[]; bad: string[] } {
  const ok: string[] = [];
  const bad: string[] = [];
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const p = cleanPattern(line);
    if (!p) bad.push(line);
    else if (!ok.includes(p)) ok.push(p);
  }
  return { ok, bad };
}

async function save() {
  const n = parse(never.value);
  const a = parse(always.value);
  const bad = [...n.bad, ...a.bad];
  if (bad.length) return say(`Not saved. These entries cannot match a web address: ${bad.join(', ')}`, 'bad');
  const lists = { never: n.ok, always: a.ok };
  await chrome.storage.local.set({ [LISTS_KEY]: lists });
  show(lists);
  say('Saved.', 'ok');
}

async function main() {
  show(readLists((await chrome.storage.local.get(LISTS_KEY))[LISTS_KEY]));
  document.getElementById('save')!.addEventListener('click', () => void save());
  document.getElementById('defaults')!.addEventListener('click', () => {
    show(DEFAULT_LISTS);
    say('Defaults restored. Save to keep them.');
  });
  for (const t of [never, always]) t.addEventListener('input', () => say(''));
}

void main();
