#!/usr/bin/env node
// Cross off backlog items whose work is on the project's main branch. `/sig:build` writes a `Built:`
// line under an item and leaves its heading open; the item is struck only here, once that same line
// is in `.planning/BACKLOG.md` on the main branch, so built work that was never merged stays open.
// Checking the records file on main, not commit ancestry, holds for merge commits, squash merges
// and rebase merges alike.
//
// An item is crossed off only when both hold:
// - here, it is open and has a `Built:` line;
// - on the main branch, the entry with the same title carries every one of those `Built:` lines.
//   Matching the line, not only the title, keeps an older entry with the same title from counting.
//
// The main branch is origin's default branch (`origin/HEAD`, else `origin/main` or `origin/master`),
// fetched first. A project with no remote at all uses its local `main` or `master`. If the fetch
// fails, the last fetched copy is used and the report says so: anything on it was on main.
//
// The struck heading carries the date of the commit that added the `Built:` line, as main's history
// has it (git log -S; for a merge commit, the branch commit's date), so two
// branches that cross off the same item write the same line and merge cleanly. Only BACKLOG.md is
// written and committed; if it has uncommitted edits, nothing is written and the report says why.
//
// `start-build.js` runs this before every `/sig:build`; `sprint.js` runs it once before a sprint.
// It never pushes. Run it alone to see what is built and waiting:
//
// usage: node confirm-built.js [--no-fetch] [--no-commit]

import { spawnSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { findRecordsRoot } from '../../hooks/records-root.js';
import { gitEnv } from './git-env.js';
import { parseEntries } from './open-items.js';

const FILE = join('.planning', 'BACKLOG.md');
const FETCH_SECONDS = 30;
const norm = (s) => String(s).toLowerCase().replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim();

// Never wait on a password or passphrase: a fetch that would ask fails, and the last copy is used.
const NO_PROMPT_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_SSH_COMMAND: 'ssh -oBatchMode=yes -oConnectTimeout=10' };

function git(root, args, { timeout } = {}) {
  const r = spawnSync('git', args, { cwd: root, timeout, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...gitEnv(root), ...NO_PROMPT_ENV } });
  return { ok: r.status === 0 && !r.error, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() || r.error?.message || '' };
}


/**
 * The main branch to check against: `{ ref, label, remote }`, or `{ ref: null, why }`.
 * `remote` is the branch name on origin when there is one, for fetching.
 */
export function mainRef(root) {
  if (git(root, ['remote', 'get-url', 'origin']).ok) {
    const head = git(root, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
    const names = head.ok && head.out ? [head.out.replace(/^origin\//, '')] : ['main', 'master'];
    for (const n of names) if (git(root, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${n}`]).ok) return { ref: `origin/${n}`, label: `origin/${n}`, remote: n };
    // Never fetched yet: the name is still known, so a fetch can bring it.
    return { ref: `origin/${names[0]}`, label: `origin/${names[0]}`, remote: names[0], unfetched: true };
  }
  for (const n of ['main', 'master'])
    if (git(root, ['rev-parse', '--verify', '-q', `refs/heads/${n}`]).ok) return { ref: n, label: `the local ${n} branch (this project has no remote)`, remote: null };
  return { ref: null, why: 'this project has no remote and no main or master branch' };
}

/**
 * The open built entries of `localMd` whose `Built:` lines are all on main (`mainMd`), and the rest
 * still waiting. Entries are compared by title; a struck or open entry on main counts alike.
 * `differs`: waiting entries whose title is on main with `Built:` lines that are not these (one
 * reworded on main, say), which no later build will settle on its own.
 */
export function confirmable(localMd, mainMd) {
  const onMain = parseEntries(mainMd).filter((e) => e.level >= 3);
  const ready = [];
  const waiting = [];
  const differs = [];
  for (const e of parseEntries(localMd)) {
    if (!e.built) continue;
    const there = onMain.filter((m) => norm(m.title) === norm(e.title)).flatMap((m) => m.allBuiltLines);
    if (e.builtLines.every((l) => there.includes(l))) ready.push(e);
    else {
      waiting.push(e);
      if (there.length) differs.push(e);
    }
  }
  return { ready, waiting, differs };
}

/** `md` with each of `entries` struck: `### ~~<heading>~~ · **DONE — <date>**`, the date per entry. */
export function strike(md, entries, dateOf) {
  const eol = md.includes('\r\n') ? '\r\n' : '\n';
  const lines = md.split(/\r?\n/);
  for (const e of entries) {
    const i = e.line - 1;
    const m = lines[i]?.match(/^(#{3,6})\s+(.*\S)\s*$/);
    if (!m || m[2] !== e.heading) return null;
    lines[i] = `${m[1]} ~~${e.heading}~~ · **DONE — ${dateOf(e)}**`;
  }
  return lines.join(eol);
}

/** The date (YYYY-MM-DD) of the commit on `ref` that brought `line` to the backlog, or null. */
function arrivedOn(root, ref, line) {
  const r = git(root, ['log', '-1', '--format=%cs', `-S${line}`, ref, '--', FILE]);
  return r.ok && /^\d{4}-\d{2}-\d{2}$/.test(r.out) ? r.out : null;
}

/**
 * Cross off what is on main. Returns what it did, for the report:
 * `{ crossed: string[], waiting: string[], checked: string|null, problem: string|null, committed: boolean }`.
 */
export function crossOff(root, { fetch = true, commit = true, today = new Date().toISOString().slice(0, 10) } = {}) {
  const path = join(root, FILE);
  let md;
  try {
    md = readFileSync(path, 'utf8');
  } catch {
    return { crossed: [], waiting: [], checked: null, problem: null, committed: false };
  }
  const built = parseEntries(md).filter((e) => e.level >= 3 && e.built);
  const result = { crossed: [], waiting: built.map((e) => e.title), checked: null, problem: null, committed: false };
  if (!built.length) return result;
  const main = mainRef(root);
  if (!main.ref) return { ...result, problem: `nothing was crossed off: ${main.why}` };
  result.checked = main.label;
  let stale = '';
  if (fetch && main.remote) {
    const f = git(root, ['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${main.remote}:refs/remotes/origin/${main.remote}`], { timeout: FETCH_SECONDS * 1000 });
    if (!f.ok) stale = `could not fetch ${main.label} (${f.err.split('\n')[0] || 'no reason given'}), so the last fetched copy was used`;
  }
  const shown = git(root, ['show', `${main.ref}:./${FILE}`]);
  if (!shown.ok) return { ...result, problem: stale || `nothing was crossed off: ${main.label} has no ${FILE}${main.unfetched ? ' (it was never fetched)' : ''}` };
  const { ready, waiting, differs } = confirmable(md, shown.out);
  result.waiting = waiting.map((e) => e.title);
  result.problem =
    [
      stale,
      ...differs.map((e) => `"${e.title}" is on ${main.label} with a different \`Built:\` line, so it waits; make the line here match the one there to cross it off`),
    ]
      .filter(Boolean)
      .join('; ') || null;
  if (!ready.length) return result;
  // Uncommitted edits to the backlog are the person's or the agent's: never commit them with this.
  const dirty = git(root, ['status', '--porcelain', '--', FILE]);
  if (!dirty.ok || dirty.out) {
    return { ...result, waiting: [...result.waiting, ...ready.map((e) => e.title)], problem: `${ready.length} item${ready.length === 1 ? ' is' : 's are'} on ${main.label} and not crossed off: ${FILE} has uncommitted changes. Commit them and run this again.` };
  }
  const next = strike(md, ready, (e) => e.builtLines.map((l) => arrivedOn(root, main.ref, l)).filter(Boolean).sort().pop() ?? today);
  if (next === null) return { ...result, problem: `nothing was crossed off: ${FILE} changed while it was read` };
  // Read back: exactly those entries are now done, and nothing else changed.
  const after = parseEntries(next);
  const before = parseEntries(md);
  const titles = new Set(ready.map((e) => e.line));
  const okBack =
    after.length === before.length &&
    after.every((e, i) => (titles.has(before[i].line) ? e.done && norm(e.title) === norm(before[i].title) : e.heading === before[i].heading && e.body === before[i].body));
  if (!okBack) return { ...result, problem: `nothing was crossed off: the struck headings did not read back as done` };
  const tmp = `${path}.signal-confirm-${process.pid}`;
  writeFileSync(tmp, next);
  renameSync(tmp, path);
  result.crossed = ready.map((e) => e.title);
  if (commit) {
    const what = ready.length === 1 ? `"${ready[0].title}"` : `${ready.length} items`;
    // Only BACKLOG.md, with Signal's own message: the project's commit hooks and signing are for its
    // code, and a hook or a signing prompt must never stop or stall the start of a build.
    const c = git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', `Backlog: cross off ${what}, built and on ${main.ref}`, '--', FILE], { timeout: FETCH_SECONDS * 1000 });
    result.committed = c.ok;
    if (!c.ok) {
      // Left uncommitted, the struck file would be swept into the build's own commit, or read by a
      // sprint as an attempt's leftover change. Put it back.
      writeFileSync(path, md);
      result.crossed = [];
      result.waiting = [...result.waiting, ...ready.map((e) => e.title)];
      result.problem = `${ready.length} item${ready.length === 1 ? ' is' : 's are'} on ${main.label} and not crossed off: the commit failed (${c.err.split('\n')[0] || 'no reason given'})`;
    }
  }
  return result;
}

/** The report, in plain words. Empty when there is nothing built. */
export function report(r) {
  const out = [];
  if (r.crossed.length) out.push(`Signal: crossed off ${r.crossed.length} item${r.crossed.length === 1 ? '' : 's'} whose work is on ${r.checked}:\n${r.crossed.map((t) => `- ${t}\n`).join('')}`);
  if (r.waiting.length)
    out.push(
      `Signal: ${r.waiting.length} item${r.waiting.length === 1 ? ' is' : 's are'} built and waiting for the work to reach ${r.checked ?? 'the main branch'}; each is crossed off then:\n` +
        r.waiting.map((t) => `- ${t}\n`).join(''),
    );
  if (r.problem) out.push(`Signal: ${r.problem}.\n`);
  return out.join('');
}

function main(argv) {
  const root = findRecordsRoot(process.cwd());
  if (!root) {
    process.stdout.write('Signal: no .planning/BACKLOG.md here (or not in a git repository).\n');
    return 0;
  }
  const r = crossOff(root, { fetch: !argv.includes('--no-fetch'), commit: !argv.includes('--no-commit') });
  process.stdout.write(report(r) || 'Signal: no item in .planning/BACKLOG.md is built and waiting.\n');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main(process.argv.slice(2)));
