// Runs the task set (eval/tasks.json) on one or more models through the
// running backend container, scores every reply, and writes the results.
//
//   node eval/run.mjs                       both default models, real billed requests
//   node eval/run.mjs --model vendor/x      one model (repeat --model for more)
//   node eval/run.mjs --only math-bayes     one task (repeat --only for more)
//   node eval/run.mjs --container ask-feynman-test   against the mock test container
//   node eval/run.mjs --score eval/results/runs-….jsonl   re-score saved runs, no requests
//
// The OpenRouter key never leaves the container: tasks go in on stdin of
// `docker exec … /app/ask-feynman eval`, results come back on stdout.
// Writes eval/results/runs-<time>.jsonl and summary-<time>.md, and copies
// the summary to eval/RESULTS.md.
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_MODELS = ['deepseek/deepseek-v4.1-flash', 'z-ai/glm-5.3-flash'];

// ---------- arguments ----------

const args = { model: [], only: [], container: 'ask-feynman', tasks: join(HERE, 'tasks.json'), score: '' };
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i].replace(/^--/, '');
  const v = process.argv[++i];
  if (!(k in args) || v === undefined) {
    console.error(`unknown or incomplete option: ${process.argv[i - 1]}`);
    process.exit(2);
  }
  if (Array.isArray(args[k])) args[k].push(v);
  else args[k] = v;
}
const models = args.model.length ? args.model : DEFAULT_MODELS;

// ---------- tasks ----------

function pngSize(buf) {
  if (buf.toString('ascii', 1, 4) !== 'PNG') throw new Error('not a PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function loadTasks() {
  let tasks = JSON.parse(readFileSync(args.tasks, 'utf8'));
  if (args.only.length) tasks = tasks.filter((t) => args.only.includes(t.id));
  if (!tasks.length) throw new Error('no tasks selected');
  return tasks;
}

/** The selection exactly as the extension would send it, images embedded. */
function wireSelection(task) {
  const sel = structuredClone(task.selection);
  if (sel.target_file) {
    const buf = readFileSync(join(HERE, sel.target_file));
    sel.target = { mime: 'image/png', data: buf.toString('base64'), ...pngSize(buf) };
    delete sel.target_file;
  }
  return sel;
}

// ---------- running ----------

function runInContainer(tasks) {
  const input = JSON.stringify(tasks.map((t) => ({ id: t.id, selection: wireSelection(t) })));
  const argv = ['exec', '-i', args.container, '/app/ask-feynman', 'eval', ...models.flatMap((m) => ['-model', m])];
  return new Promise((resolve, reject) => {
    const p = spawn('docker', argv, { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('error', reject);
    p.on('close', (code) => {
      const runs = out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
      if (code !== 0 && !runs.length) reject(new Error(`docker exec exited with ${code}`));
      else resolve(runs);
    });
    p.stdin.end(input);
  });
}

// ---------- scoring ----------

const words = (s) => (s.match(/\S+/g) ?? []).length;
const sentences = (s) => (s.replace(/\b(e\.g|i\.e|vs|etc)\./gi, '').match(/[.!?](\s|$)/g) ?? []).length || 1;
const withoutCode = (s) => s.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ');
// LaTeX commands such as \frac or \sqrt, $$ blocks, or \( \) delimiters.
const LATEX = /\\(frac|sqrt|sum|prod|int|alpha|beta|gamma|theta|eta|nabla|cdot|times|left|right|mathbf|mathrm|text|pm|leq|geq|neq|approx|mid)\b|\$\$|\\\(|\\\[/;

/** Returns the list of failed checks for one reply; empty means it passed. */
function failedChecks(task, ans) {
  const failed = [];
  const text = `${ans.core_idea}\n${ans.explanation}`.toLowerCase();
  for (const group of task.checks?.must_mention ?? []) {
    if (!group.some((term) => text.includes(term.toLowerCase()))) failed.push(`mentions none of: ${group.join(' / ')}`);
  }
  const labels = (ans.diagrams ?? []).flatMap((d) => [d.caption, ...(d.nodes ?? []).map((n) => n.label), ...(d.edges ?? []).map((e) => e.label)]);
  if ([ans.core_idea, withoutCode(ans.explanation), ans.reading_on, ...labels].some((s) => LATEX.test(s ?? ''))) failed.push('contains LaTeX');
  if (sentences(ans.core_idea) > 3) failed.push(`core idea has ${sentences(ans.core_idea)} sentences`);
  const max = task.checks?.max_words ?? 450;
  if (words(ans.explanation) > max) failed.push(`explanation has ${words(ans.explanation)} words (limit ${max})`);
  return failed;
}

function score(tasks, runs) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return runs.map((r) => {
    const task = byId.get(r.task);
    const failed = !r.ok ? [`no valid reply (${r.code})`] : task ? failedChecks(task, r.answer) : ['unknown task'];
    const cost = r.attempts.reduce((s, a) => s + (a.cost || 0), 0);
    return { ...r, category: task?.category ?? '?', success: failed.length === 0, failed, cost, firstValid: !!r.attempts[0]?.valid };
  });
}

// ---------- report ----------

const pct = (k, n) => `${k}/${n} (${Math.round((100 * k) / n)}%)`;
const secs = (ms) => (ms >= 0 ? `${(ms / 1000).toFixed(1)} s` : '–');
function quantile(xs, q) {
  const s = xs.filter((x) => x >= 0).sort((a, b) => a - b);
  if (!s.length) return -1;
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
}
const money = (x) => (x > 0 ? `$${x < 0.01 ? x.toFixed(5) : x.toFixed(4)}` : 'not reported');

function report(scored, tasks, when) {
  const lines = [];
  const ms = [...new Set(scored.map((r) => r.model))];
  lines.push('# Ask Feynman: model comparison', '');
  lines.push(`Run ${when} on ${tasks.length} tasks (${countBy(tasks, 'category')}). Every reply must be JSON that follows the answer schema; a reply that fails the check is retried once with the validator's error message.`, '');
  lines.push('| Model | Success | Valid JSON, first try | Valid JSON, after ≤1 retry | Retries | First text, median | Total, median | Total, p90 | Cost, all tasks | Cost per task |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const m of ms) {
    const rs = scored.filter((r) => r.model === m);
    const n = rs.length;
    const cost = rs.reduce((s, r) => s + r.cost, 0);
    lines.push(`| \`${m}\` | ${pct(rs.filter((r) => r.success).length, n)} | ${pct(rs.filter((r) => r.firstValid).length, n)} | ${pct(rs.filter((r) => r.ok).length, n)} | ${rs.filter((r) => r.attempts.length > 1).length} | ${secs(quantile(rs.map((r) => r.first_text_ms), 0.5))} | ${secs(quantile(rs.map((r) => r.total_ms), 0.5))} | ${secs(quantile(rs.map((r) => r.total_ms), 0.9))} | ${money(cost)} | ${money(cost / n)} |`);
  }
  lines.push('', '**Definitions.** *Success*: a valid reply (after at most one retry) that also passes the task\'s checks — it mentions the key ideas listed in `tasks.json`, has no LaTeX, keeps the core idea to at most three sentences, and keeps the explanation under the word limit (450 unless the task sets one). *Valid JSON*: the reply parsed and passed the backend\'s answer check (`backend/internal/answer`). *First text*: time until the first readable words reached the panel. *Total*: time until the final, validated answer, retry included. *Cost*: as reported by OpenRouter for every attempt, retries included. Latency was measured from inside the backend container, one request at a time.', '');

  lines.push('## Per task', '');
  lines.push(`| Task | Category | ${ms.map((m) => `\`${m}\``).join(' | ')} |`);
  lines.push(`|---|---|${ms.map(() => '---').join('|')}|`);
  for (const t of tasks) {
    const cells = ms.map((m) => {
      const r = scored.find((x) => x.model === m && x.task === t.id);
      if (!r) return '–';
      const mark = r.success ? '✅' : '❌';
      const retry = r.attempts.length > 1 ? (r.ok ? ' (after retry)' : '') : '';
      const why = r.failed.length ? ` ${r.failed.join('; ')}` : '';
      return `${mark}${retry} ${secs(r.total_ms)}${why}`;
    });
    lines.push(`| ${t.id} | ${t.category} | ${cells.join(' | ')} |`);
  }

  const problems = scored.filter((r) => r.attempts.some((a) => !a.valid));
  if (problems.length) {
    lines.push('', '## Replies that failed the answer check', '');
    for (const r of problems) {
      r.attempts.forEach((a, i) => {
        if (!a.valid) lines.push(`- \`${r.model}\` · ${r.task} · attempt ${i + 1}: ${a.error.replace(/\|/g, '\\|').slice(0, 300)}`);
      });
    }
  }
  return lines.join('\n') + '\n';
}

function countBy(xs, k) {
  const c = {};
  for (const x of xs) c[x[k]] = (c[x[k]] ?? 0) + 1;
  return Object.entries(c).map(([name, n]) => `${n} ${name}`).join(', ');
}

// ---------- main ----------

const tasks = loadTasks();
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outDir = join(HERE, 'results');
mkdirSync(outDir, { recursive: true });
let runs;
let runsFile;
if (args.score) {
  runsFile = args.score;
  runs = readFileSync(runsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
} else {
  console.error(`running ${tasks.length} tasks × ${models.length} models in container ${args.container}`);
  runs = await runInContainer(tasks);
  runsFile = join(outDir, `runs-${stamp}.jsonl`);
  writeFileSync(runsFile, runs.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
const scored = score(tasks, runs);
const md = report(scored, tasks, new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC');
const summary = join(outDir, `summary-${stamp}.md`);
writeFileSync(summary, md);
const official = !args.only.length && !args.score && args.container === 'ask-feynman';
if (official) copyFileSync(summary, join(HERE, 'RESULTS.md'));
console.log(md);
console.error(`runs: ${relative(process.cwd(), runsFile)}\nsummary: ${relative(process.cwd(), summary)}${official ? '\ncopied to eval/RESULTS.md' : ''}`);
