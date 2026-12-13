#!/usr/bin/env node
// Cross off backlog items and bugs whose work is on the project's main branch. `/sig:build` writes a
// `Built:` line under an item and leaves it open; the item is crossed off only here, once that same
// line is in the same file (`.planning/BACKLOG.md` or `.planning/BUGS.md`) on the main branch, so
// built work that was never merged stays open. A bug in the classic shape (its own `## ` heading and a
// `**Status:**` line) is marked fixed in that line instead of struck.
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
// branches that cross off the same item write the same line and merge cleanly. Only those two files
// are written and committed; one with uncommitted edits is left as it is and the report says why.
//
// It also tells, and only tells, about an open item whose last line is `Stopped:` although its work
// has since reached the main branch (`stoppedOnMain`): nothing else would ever point it out.
//
// `start-build.js` runs this before every `/sig:build`; `sprint.js` runs it once before a sprint.
// It never pushes. Run it alone to see what is built and waiting:
//
// usage: node confirm-built.js [--no-fetch] [--no-commit]

import { spawnSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { findRecordsRoot } from '../../hooks/records-root.js';
import { gitEnv } from './git-env.js';
import { outsideFiles, parseEntries, shapeOf } from './open-items.js';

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

/** Fetch the main branch `mainRef` named, never waiting on a password. Null when it worked or there is no remote; else why not. */
export function fetchMain(root, main, seconds = FETCH_SECONDS) {
  if (!main.remote) return null;
  const f = git(root, ['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${main.remote}:refs/remotes/origin/${main.remote}`], { timeout: seconds * 1000 });
  return f.ok ? null : `could not fetch ${main.label} (${f.err.split('\n')[0] || 'no reason given'}), so the last fetched copy was used`;
}

/** The records files crossed off, and how each is read: BUGS.md as bugs (a classic `## ` bug is an item). */
const FILES = ['BACKLOG.md', 'BUGS.md'];
const read = (md, name) => parseEntries(md, { bugs: name === 'BUGS.md' });
/** How a crossed-off item is named in the report: a bug says so. */
const label = (e, name) => (name === 'BUGS.md' ? `${e.title} (BUGS.md)` : e.title);

/**
 * The open built entries of `localMd` whose `Built:` lines are all on main (`mainMd`), and the rest
 * still waiting. Entries are compared by title, within the same file (`{ bugs }` for BUGS.md); a
 * finished or open entry on main counts alike.
 * `differs`: waiting entries whose title is on main with `Built:` lines that are not these (one
 * reworded on main, say), which no later build will settle on its own.
 */
export function confirmable(localMd, mainMd, { bugs = false } = {}) {
  const onMain = parseEntries(mainMd, { bugs }).filter((e) => e.item);
  const ready = [];
  const waiting = [];
  const differs = [];
  for (const e of parseEntries(localMd, { bugs })) {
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

/**
 * `md` with each of `entries` crossed off, the date per entry. An entry with a `**Status:**` line (a
 * bug in the classic shape) gets that line rewritten, `**Status:** fixed <date>: built, and on <ref>
 * (was: <old status>)`, the way that shape marks a fixed bug; any other gets its heading struck,
 * `### ~~<heading>~~ · **DONE — <date>**`. Null when a line is not where the entry says.
 */
export function strike(md, entries, dateOf, ref = 'the main branch') {
  const eol = md.includes('\r\n') ? '\r\n' : '\n';
  const lines = md.split(/\r?\n/);
  for (const e of entries) {
    if (e.status) {
      const i = e.status.line - 1;
      const m = lines[i]?.match(/^(\s*\*\*Status:\*\*)\s*(.*?)\s*$/);
      if (!m || m[2] !== e.status.text) return null;
      lines[i] = `${m[1]} fixed ${dateOf(e)}: built, and on ${ref} (was: ${e.status.text})`;
      continue;
    }
    const i = e.line - 1;
    const m = lines[i]?.match(/^(#{2,6})\s+(.*\S)\s*$/);
    if (!m || m[2] !== e.heading) return null;
    lines[i] = `${m[1]} ~~${e.heading}~~ · **DONE — ${dateOf(e)}**`;
  }
  return lines.join(eol);
}

/** The date (YYYY-MM-DD) of the commit on `ref` that brought `line` to `file`, or null. */
function arrivedOn(root, ref, file, line) {
  const r = git(root, ['log', '-1', '--format=%cs', `-S${line}`, ref, '--', file]);
  return r.ok && /^\d{4}-\d{2}-\d{2}$/.test(r.out) ? r.out : null;
}

/** What a sprint writes when it stops an item: it kept none of the work, so none of it can be on main. */
const NOTHING_KEPT_RE = /\bNothing from them was kept\b/;

/**
 * Whether work on `entry` came to `ref` with its `Stopped:` line. The commit that brought the line to
 * the main line of history (a merge, or a squash) is read first: it counts when it changed a file the
 * item's `Files:` list covers, or, for an item with no list, any file outside `.planning/`. A rebase
 * merge has no such commit, since the line's own commit may hold only the records; there, the commits
 * from the item's `Picked:` line (or its `Files:` line) up to the `Stopped:` one are read the same way.
 * Told wrongly after such a rebase when someone else's commit in that range changed a listed file.
 * Not seen: a `Stopped:` line reworded on main later, and rebased work on an item with no `Files:` list.
 */
function workCameWith(root, ref, rel, entry) {
  const paths = (r) => (r.ok ? r.out.split('\n').filter(Boolean) : []);
  const code = ['--', ':/', ':(exclude).planning'];
  const { files } = shapeOf(entry.body);
  const covered = (changed) => (files.length ? outsideFiles(files, changed).length < changed.length : changed.length > 0);
  const carrier = git(root, ['log', '-1', '--first-parent', '-m', '--format=%H', `-S${entry.stoppedLine}`, ref, '--', rel]).out;
  if (!carrier) return false;
  const brought = paths(git(root, ['show', '--first-parent', '-m', '--format=', '--name-only', carrier, ...code]));
  if (covered(brought)) return true;
  if (!files.length || git(root, ['rev-parse', '--verify', '-q', `${carrier}^2`]).ok) return false;
  const lines = entry.body.split('\n');
  const start = lines.findLast((l) => /^\s*(?:[-*]\s+)?\**Picked\b/i.test(l)) ?? lines.findLast((l) => /^\s*(?:[-*]\s+)?\**Files\b/i.test(l));
  const from = start && addedIn(root, carrier, rel, entry, start.trim());
  return Boolean(from) && covered(paths(git(root, ['log', '--format=', '--name-only', `${from}..${carrier}`, ...code])));
}

/** The commit that added `line` to this entry: many items say `Picked: As asked`, so it is read in the entry's own text. */
function addedIn(root, carrier, rel, entry, line) {
  let from = null;
  for (const sha of git(root, ['log', '-100', '--format=%H', carrier, '--', rel]).out.split('\n').filter(Boolean)) {
    const then = read(git(root, ['show', `${sha}:./${rel}`]).out, basename(rel)).find((e) => e.item && norm(e.title) === norm(entry.title));
    if (!then?.body.split('\n').some((l) => l.trim() === line)) break;
    from = sha;
  }
  return from;
}

/**
 * The open entries of `local` whose last line is `Stopped:` although their work is on main: the entry
 * with the same title there ends in that same line, and work came with it (`workCameWith`).
 */
function stoppedOnMain(root, ref, rel, local, onMain) {
  return local.filter(
    (e) => isStopped(e) && onMain.some((m) => isStopped(m) && norm(m.title) === norm(e.title) && m.stoppedLine === e.stoppedLine) && workCameWith(root, ref, rel, e),
  );
}
const isStopped = (e) => Boolean(e.item && !e.done && !e.built && e.stoppedLine && !NOTHING_KEPT_RE.test(e.stoppedLine));

/**
 * Cross off what is on main, in BACKLOG.md and BUGS.md. Returns what it did, for the report:
 * `{ crossed: string[], waiting: string[], stopped: {label: string, at: string, line: string}[],
 * checked: string|null, problem: string|null, committed: boolean }`. `stopped` is only told, never changed.
 * Each file is settled on its own: uncommitted edits to one leave only that one as it was.
 */
export function crossOff(root, { fetch = true, commit = true, today = new Date().toISOString().slice(0, 10) } = {}) {
  const files = [];
  for (const name of FILES) {
    const path = join(root, '.planning', name);
    let md;
    try {
      md = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    const entries = read(md, name);
    const built = entries.filter((e) => e.built);
    if (built.length || entries.some(isStopped)) files.push({ name, rel: join('.planning', name), path, md, entries, built });
  }
  const result = { crossed: [], waiting: files.flatMap((f) => f.built.map((e) => label(e, f.name))), stopped: [], checked: null, problem: null, committed: false };
  const anyBuilt = files.some((f) => f.built.length);
  if (!files.length) return result;
  const main = mainRef(root);
  if (!main.ref) return anyBuilt ? { ...result, problem: `nothing was crossed off: ${main.why}` } : result;
  result.checked = main.label;
  const problems = [];
  const unfetched = fetch ? fetchMain(root, main) : null;
  if (unfetched) problems.push(unfetched);
  const waiting = [];
  const written = [];
  for (const f of files) {
    const shown = git(root, ['show', `${main.ref}:./${f.rel}`]);
    if (!shown.ok) {
      if (!f.built.length) continue;
      waiting.push(...f.built.map((e) => label(e, f.name)));
      problems.push(`nothing in ${f.name} was crossed off: ${main.label} has no ${f.rel}${main.unfetched ? ' (it was never fetched)' : ''}`);
      continue;
    }
    result.stopped.push(
      ...stoppedOnMain(root, main.ref, f.rel, f.entries, read(shown.out, f.name)).map((e) => ({ label: label(e, f.name), at: `${f.name} line ${e.line}`, line: e.stoppedLine })),
    );
    const { ready, waiting: still, differs } = confirmable(f.md, shown.out, { bugs: f.name === 'BUGS.md' });
    waiting.push(...still.map((e) => label(e, f.name)));
    problems.push(...differs.map((e) => `"${e.title}" is on ${main.label} with a different \`Built:\` line, so it waits; make the line here match the one there to cross it off`));
    if (!ready.length) continue;
    const some = `${ready.length} item${ready.length === 1 ? ' is' : 's are'} on ${main.label} and not crossed off`;
    // Uncommitted edits to a records file are the person's or the agent's: never commit them with this.
    const dirty = git(root, ['status', '--porcelain', '--', f.rel]);
    if (!dirty.ok || dirty.out) {
      waiting.push(...ready.map((e) => label(e, f.name)));
      problems.push(`${some}: ${f.rel} has uncommitted changes. Commit them and run this again.`);
      continue;
    }
    const dateOf = (e) => e.builtLines.map((l) => arrivedOn(root, main.ref, f.rel, l)).filter(Boolean).sort().pop() ?? today;
    const next = strike(f.md, ready, dateOf, main.ref);
    // Read back: exactly those entries are now done, and nothing else changed.
    const after = next === null ? [] : read(next, f.name);
    const before = read(f.md, f.name);
    const lines = new Set(ready.map((e) => e.line));
    const okBack =
      next !== null &&
      after.length === before.length &&
      after.every((e, i) => (lines.has(before[i].line) ? e.done && norm(e.title) === norm(before[i].title) : e.heading === before[i].heading && e.body === before[i].body));
    if (!okBack) {
      waiting.push(...ready.map((e) => label(e, f.name)));
      problems.push(`${some}: the changed ${f.name} did not read back as those items finished, so it was left as it was`);
      continue;
    }
    const tmp = `${f.path}.signal-confirm-${process.pid}`;
    writeFileSync(tmp, next);
    renameSync(tmp, f.path);
    written.push({ ...f, ready });
  }
  result.waiting = waiting;
  result.crossed = written.flatMap((f) => f.ready.map((e) => label(e, f.name)));
  if (written.length && commit) {
    const all = written.flatMap((f) => f.ready);
    const what = all.length === 1 ? `"${all[0].title}"` : `${all.length} items`;
    const kind = written.length > 1 ? 'Records' : written[0].name === 'BUGS.md' ? 'Bugs' : 'Backlog';
    // Only the records files, with Signal's own message: the project's commit hooks and signing are
    // for its code, and a hook or a signing prompt must never stop or stall the start of a build.
    const c = git(
      root,
      ['-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', `${kind}: cross off ${what}, built and on ${main.ref}`, '--', ...written.map((f) => f.rel)],
      { timeout: FETCH_SECONDS * 1000 },
    );
    result.committed = c.ok;
    if (!c.ok) {
      // Left uncommitted, the changed files would be swept into the build's own commit, or read by a
      // sprint as an attempt's leftover change. Put them back.
      for (const f of written) writeFileSync(f.path, f.md);
      result.waiting = [...result.waiting, ...result.crossed];
      result.crossed = [];
      problems.push(`${all.length} item${all.length === 1 ? ' is' : 's are'} on ${main.label} and not crossed off: the commit failed (${c.err.split('\n')[0] || 'no reason given'})`);
    }
  }
  result.problem = anyBuilt || result.stopped.length ? problems.join('; ') || null : null;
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
  if (r.stopped?.length) {
    const one = r.stopped.length === 1;
    out.push(
      `Signal: ${r.stopped.length} open item${one ? ' ends' : 's end'} in a \`Stopped:\` line, and work on ${one ? 'it' : 'them'} seems to have reached ${r.checked}:\n` +
        r.stopped.map((s) => `- ${s.label} (${s.at}): ${s.line.length > 200 ? s.line.slice(0, 199).trimEnd() + '…' : s.line}\n`).join('') +
        `Nothing was changed. Tell the person and ask whether ${one ? 'it is' : 'each is'} finished. If it is, add a \`Built:\` line under it saying what was built; ` +
        'it is crossed off once that line is on the main branch. If it is not, add a dated `Reopened:` line saying what is left, and Signal stops pointing it out.\n',
    );
  }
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
  process.stdout.write(report(r) || 'Signal: no item in .planning/BACKLOG.md or BUGS.md is built and waiting.\n');
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main(process.argv.slice(2)));
