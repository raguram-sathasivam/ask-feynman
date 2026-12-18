// src/shared/gate.ts
var LISTS_KEY = "site-lists", DEFAULT_LISTS = {
  never: [
    "amazon.*",
    "flipkart.com",
    "ebay.*",
    "walmart.com",
    "aliexpress.com",
    "etsy.com",
    "myntra.com",
    "facebook.com",
    "instagram.com",
    "threads.net",
    "x.com",
    "twitter.com",
    "tiktok.com",
    "linkedin.com",
    "reddit.com",
    "pinterest.com",
    "youtube.com"
  ],
  always: [
    "medium.com",
    "substack.com",
    "dev.to",
    "hashnode.dev",
    "github.io",
    "arxiv.org",
    "developer.mozilla.org",
    "wikipedia.org",
    "x.com/*/article/*",
    "twitter.com/*/article/*",
    "linkedin.com/pulse/*"
  ]
};
function cleanPattern(raw) {
  let p = raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^\*\./, "").replace(/^www\./, "");
  if (p = p.replace(/[?#].*$/, "").replace(/\/+$/, ""), !p || /\s/.test(p)) return "";
  let host = p.split("/")[0];
  return /^[a-z0-9*][a-z0-9*.-]*$/.test(host) && host.replace(/\*/g, "").replace(/\./g, "") !== "" ? p : "";
}
function readLists(v) {
  let o = v && typeof v == "object" ? v : {}, list = (x, d) => Array.isArray(x) ? x.filter((p) => typeof p == "string" && cleanPattern(p) !== "").slice(0, 500) : d;
  return { never: list(o.never, DEFAULT_LISTS.never), always: list(o.always, DEFAULT_LISTS.always) };
}

// src/options/options.ts
var never = document.getElementById("never"), always = document.getElementById("always"), status = document.getElementById("status");
function show(lists) {
  never.value = lists.never.join(`
`), always.value = lists.always.join(`
`);
}
function say(text, cls = "") {
  status.textContent = text, status.className = cls;
}
function parse(text) {
  let ok = [], bad = [];
  for (let line of text.split(`
`).map((l) => l.trim()).filter(Boolean)) {
    let p = cleanPattern(line);
    p ? ok.includes(p) || ok.push(p) : bad.push(line);
  }
  return { ok, bad };
}
async function save() {
  let n = parse(never.value), a = parse(always.value), bad = [...n.bad, ...a.bad];
  if (bad.length) return say(`Not saved. These entries cannot match a web address: ${bad.join(", ")}`, "bad");
  let lists = { never: n.ok, always: a.ok };
  await chrome.storage.local.set({ [LISTS_KEY]: lists }), show(lists), say("Saved.", "ok");
}
async function main() {
  show(readLists((await chrome.storage.local.get(LISTS_KEY))[LISTS_KEY])), document.getElementById("save").addEventListener("click", () => void save()), document.getElementById("defaults").addEventListener("click", () => {
    show(DEFAULT_LISTS), say("Defaults restored. Save to keep them.");
  });
  for (let t of [never, always]) t.addEventListener("input", () => say(""));
}
main();
