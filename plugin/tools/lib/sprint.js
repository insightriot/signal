#!/usr/bin/env node
// The sprint runner (`/sig:sprint`, SLIM-SIGNAL.md step 4). The person sizes several backlog items in
// one sitting (each gets a `Picked:` line); this script then builds them one after another, unattended,
// each in a fresh Claude Code session running `/sig:build <title>`. The loop's shape is bmad-loop's:
// a plain script picks the item, starts a fresh session, runs the tests itself, keeps the work only
// when they pass, retries a fixed number of times, then stops the item and moves on.
//
// An item is KEPT only when all of these hold after its session:
// - the item has a `Built:` line it did not have when the item started (its heading stays open:
//   `confirm-built.js` crosses it off once the sprint branch is merged into main);
// - something was committed and nothing is left uncommitted;
// - the project's tests, run by this script, pass.
// Before that, the end-of-build check (`hooks/check-limits-filed.js`) must have run. The script picks
// each session's id and leaves the check's note under it before the session starts; the session's own
// Stop hook removes that note once it has checked (and sent the agent back, at most once). If the note
// is still there, the hook did not run, so the script runs the check on the final message itself and
// resumes the session once with its objections. If it still objects after that, the item is kept and
// the objection is reported.
//
// An attempt that fails is undone: `git reset --hard` to the commit the item started from, then
// `git clean -fd` (never -x, so ignored files such as .env survive). That only ever happens on the
// sprint's own branch, which the script creates, and only after it refused to start on a tree with
// any change in it (or was told --discard-interrupted, below). Signal's own test record,
// `.planning/TEST-RUN.json`, is left out of that: it never counts as a change, here or when an attempt
// is judged, and the undo leaves an untracked one where it is. After the last attempt the item gets a
// dated `Stopped:` line, committed. An attempt whose session left the sprint branch or rewrote its
// history is not kept; if the script cannot get back onto the sprint branch, it stops the whole sprint
// and undoes nothing.
//
// A second run continues an interrupted one: items this sprint already built or stopped are skipped,
// and the item that was running starts again from its own start commit. If anything sits on top of
// that commit, it refuses until told --discard-interrupted, since that may be the person's own work.
// What it needs for that (the item running, its start commit, the log of attempts) lives inside .git,
// never in the work tree. It never pushes and never merges.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findRecordsRoot, notePath, readOr, recordsText, startBuild } from '../../hooks/records-root.js';
import { crossOff, report } from './confirm-built.js';
import { gitEnv } from './git-env.js';
import { BUGS_MARK, parseEntries, recordEntries, shapeOf, STOPPED_LINE_RE, titleOf } from './open-items.js';
import { RECORD_PATH, resolveTestCommand } from './test-run.js';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const STOP_CHECK = join(PLUGIN_ROOT, 'hooks', 'check-limits-filed.js');

export const DEFAULTS = { retries: 2, maxItems: 10, minutes: 60, testMinutes: 30, permissionMode: 'auto' };

/** The environment for child processes: never a vitest worker's, never the calling Claude session's. */
export const childEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VITEST') && !['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT'].includes(k)));

function git(root, ...args) {
  const r = spawnSync('git', args, { cwd: root, env: gitEnv(root), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

/**
 * `git status --porcelain` lines, untrimmed: the first two columns are the state, the path starts at the fourth.
 * A git status that fails reads as dirty, so nothing is ever thrown away on a guess. The record
 * `test-run.js` writes is left out: during EXECUTE the commit hook makes a session write it.
 */
function dirtyFiles(root) {
  const r = spawnSync('git', ['status', '--porcelain', '--untracked-files=all', '--', ':/', `:(exclude)${RECORD_PATH}`], { cwd: root, env: gitEnv(root), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 || r.error) return ['?? (git status failed, so the tree is treated as changed)'];
  return (r.stdout ?? '').split('\n').filter(Boolean);
}
const head = (root) => git(root, 'rev-parse', '--verify', '-q', 'HEAD').out || null;
/** `title` may be the whole heading as the file has it (backticks, `#12 — `, a ` · ` tag): `titleOf` reads both the same. */
const sameTitle = (e, title) => e.title.toLowerCase() === titleOf(title).toLowerCase();
/** The item titled `title` in `file`, from the records text (`recordsText`: BACKLOG.md, then BUGS.md). */
const findEntry = (text, title, file) => recordEntries(text).find((e) => e.item && e.file === file && sameTitle(e, title));
/** The records text as it stood at `commit`. */
const recordsAt = (root, commit) => ['BACKLOG.md', 'BUGS.md'].map((f) => git(root, 'show', `${commit}:./.planning/${f}`).out).join(BUGS_MARK);

/** Where the sprint keeps what a second run needs: inside .git, so it never dirties the work tree. */
function stateDir(root) {
  const p = git(root, 'rev-parse', '--git-path', 'signal-sprint').out;
  const dir = isAbsolute(p) ? p : join(root, p);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** The log of every attempt so far, on any branch. */
export function readLog(root) {
  return readOr(join(stateDir(root), 'log.jsonl'))
    .split('\n')
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
}

/**
 * The items to build, in order, from the records text (`recordsText`; BACKLOG.md's text alone works
 * too). Named titles are taken as given (an exact title, any case); with none named, every open item
 * or bug with a `Picked:` line that does not end in a `Stopped:` line, the backlog first, each file in its own order.
 * Two items with one title are refused: `/sig:build` could not tell which one its session is for.
 * @returns {{items: object[], skipped: string[]}}
 */
export function chooseItems(records, titles, finished = new Set()) {
  const entries = recordEntries(records).filter((e) => e.item);
  const skipped = [];
  let pool;
  if (titles.length) {
    pool = [];
    for (const t of titles) {
      const same = entries.filter((x) => sameTitle(x, t));
      const e = same.find((x) => !x.done && !x.built) ?? same[0];
      if (!e) skipped.push(`"${t}": no item with that exact title in BACKLOG.md or BUGS.md`);
      else pool.push(e);
    }
  } else {
    pool = entries.filter((e) => !e.done && !e.built && shapeOf(e.body).picked);
  }
  const items = [];
  for (const e of pool) {
    const key = itemKey(e);
    // One in the same file clashes even when finished: the result is read back by title and file.
    const twin = entries.find((x) => x !== e && sameTitle(x, e.title) && (x.file === e.file || (!x.done && !x.built)));
    if (e.done) skipped.push(`"${e.title}": already done`);
    else if (e.built) skipped.push(`"${e.title}": already built, and crossed off once that work is on the main branch`);
    else if (finished.has(key)) skipped.push(`"${e.title}": this sprint already ran it`);
    else if (!titles.length && e.stoppedLine) skipped.push(`"${e.title}": stopped earlier (name it to run it again)`);
    else if (twin) skipped.push(`"${e.title}" (${e.file} line ${e.line}): ${twin.file} line ${twin.line} has the same title; reword one so the two differ`);
    else if (!shapeOf(e.body).picked) skipped.push(`"${e.title}": no \`Picked:\` line, so it is not sized yet (run /sig:sprint or /sig:build on it first)`);
    else items.push(e);
  }
  return { items, skipped };
}

/** What the log knows an item by: a bug and a backlog item may share a title. Older logs have no file. */
const itemKey = ({ title, file }) => `${file ?? 'BACKLOG.md'}\0${title.toLowerCase()}`;

/**
 * `md` with `line` added as the last line of the item titled `title`: before its first subheading, and
 * before a `---` that divides it from the next bug. `bugs`: `md` is BUGS.md, where a `## ` heading can be a bug.
 */
export function addLineToItem(md, title, line, { bugs = false } = {}) {
  const lines = md.split('\n');
  const entries = parseEntries(md, { bugs });
  const i = entries.findIndex((e) => e.item && sameTitle(e, title));
  if (i < 0) return null;
  let end = i + 1 < entries.length ? entries[i + 1].line - 1 : lines.length;
  while (end > entries[i].line && /^\s*(?:-{3,}\s*)?$/.test(lines[end - 1])) end--;
  lines.splice(end, 0, md.includes('\r\n') ? `${line}\r` : line);
  return lines.join('\n');
}

/** Run Claude Code once, headless. Returns its parsed result, or why there is none. */
function runClaude(cfg, root, args) {
  const r = spawnSync(
    cfg.claude,
    [...args, '--output-format', 'json', '--permission-mode', cfg.permissionMode, '--plugin-dir', PLUGIN_ROOT, ...(cfg.budgetUsd ? ['--max-budget-usd', String(cfg.budgetUsd)] : [])],
    // SIGNAL_SPRINT: the sprint crossed off what was on main before it started; its sessions don't.
    { cwd: root, env: { ...childEnv(), SIGNAL_SPRINT: '1' }, encoding: 'utf8', timeout: cfg.minutes * 60_000, maxBuffer: 256 * 1024 * 1024 },
  );
  if (r.error) return { problem: r.error.code === 'ETIMEDOUT' ? `the session ran past ${cfg.minutes} minutes and was stopped` : `Claude Code did not start: ${r.error.message}` };
  let out;
  try {
    out = JSON.parse((r.stdout ?? '').trim().split('\n').pop());
  } catch {
    return { problem: `the session ended without a result (exit ${r.status})${r.stderr ? `: ${r.stderr.trim().slice(-300)}` : ''}` };
  }
  return {
    sessionId: out.session_id ?? null,
    message: typeof out.result === 'string' ? out.result : '',
    costUsd: typeof out.total_cost_usd === 'number' ? out.total_cost_usd : 0,
    durationMs: typeof out.duration_ms === 'number' ? out.duration_ms : 0,
    denied: Array.isArray(out.permission_denials) ? out.permission_denials.map((d) => d?.tool_name ?? 'a tool') : [],
    problem: out.is_error ? `the session ended in an error (${out.subtype ?? 'unknown'})` : null,
  };
}

/** The end-of-build check, run by the script on the session's final message. Returns its objections, or ''. */
function stopCheck(root, noteId, message) {
  const r = spawnSync(process.execPath, [STOP_CHECK], {
    cwd: root,
    env: childEnv(),
    encoding: 'utf8',
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: noteId, cwd: root, last_assistant_message: message }),
  });
  return r.status === 2 ? (r.stderr ?? '').trim() : '';
}

/** Run the project's tests. */
function runTestsOnce(cfg, root) {
  const r = spawnSync('sh', ['-c', cfg.testCommand], { cwd: root, env: childEnv(), encoding: 'utf8', timeout: cfg.testMinutes * 60_000, maxBuffer: 256 * 1024 * 1024 });
  const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd().split('\n').slice(-15).join('\n');
  return { passed: r.status === 0 && !r.error, tail };
}

/** Why the attempt cannot be kept, or null when it can. */
function judge(cfg, root, { title, file }, base) {
  const dirty = dirtyFiles(root);
  if (dirty.length) return `it left uncommitted changes (${dirty.slice(0, 5).map((l) => l.slice(3)).join(', ')}${dirty.length > 5 ? ', …' : ''})`;
  if (head(root) === base) return 'it committed nothing';
  if (!git(root, 'merge-base', '--is-ancestor', base, 'HEAD').ok) return "it rewrote the branch's history (the commit the item started from is no longer in it)";
  const e = findEntry(recordsText(root), title, file);
  if (!e) return `the item is no longer in ${file} under the same title`;
  // Only lines this session wrote count: an item named again after an earlier stop keeps its old one.
  const was = findEntry(recordsAt(root, base), title, file);
  const old = new Set((was?.body ?? '').split('\n'));
  if (!e.builtLines.some((l) => !(was?.allBuiltLines ?? []).includes(l))) {
    const stopped = e.body.split('\n').find((l) => STOPPED_LINE_RE.test(l) && !old.has(l));
    return stopped ? `the session stopped it: ${stopped.trim()}` : 'the item has no new `Built:` line';
  }
  const t = runTestsOnce(cfg, root);
  return t.passed ? null : `the tests fail (\`${cfg.testCommand}\`):\n${t.tail}`;
}

/** Throw away everything since `base`. Only ever called on the sprint branch. */
function undo(root, base, branch) {
  if (git(root, 'branch', '--show-current').out !== branch) return false;
  git(root, 'reset', '--hard', '-q', base);
  git(root, 'clean', '-fdq', '--', ':/', `:(exclude)${RECORD_PATH}`);
  return true;
}

/** Build one item, with retries. Returns its record for the summary. */
function buildItem(cfg, root, entry, n, total, say) {
  const { title, file } = entry;
  const base = head(root);
  const dir = stateDir(root);
  writeFileSync(join(dir, 'current.json'), JSON.stringify({ branch: cfg.branch, title, file, base }));
  const record = { branch: cfg.branch, title, file, outcome: 'stopped', attempts: 0, costUsd: 0, durationMs: 0, commit: null, warning: null, reason: null };
  let reason = null;
  for (let attempt = 1; attempt <= cfg.retries + 1; attempt++) {
    record.attempts = attempt;
    say(`[${n}/${total}] ${title}: attempt ${attempt} of ${cfg.retries + 1}`);
    const sessionId = randomUUID();
    startBuild(root, sessionId, findEntry(recordsText(root), title, file));
    const args = ['-p', `/sig:build ${title}`, '--session-id', sessionId];
    args.push(
      '--append-system-prompt',
      `This is a sprint run by Signal: no person is watching. Stay on the branch ${cfg.branch} and commit your work there. Do not push, open a pull request or merge.` +
        (reason ? ` A previous attempt at this item was thrown away because ${reason}` : ''),
    );
    let run = runClaude(cfg, root, args);
    record.costUsd += run.costUsd ?? 0;
    record.durationMs += run.durationMs ?? 0;
    let warning = null;
    // The note still there means the session's own end-of-build check did not run.
    if (!run.problem && existsSync(notePath(sessionId, root))) {
      const objections = stopCheck(root, sessionId, run.message);
      if (objections && run.sessionId) {
        say(`[${n}/${total}] ${title}: the end-of-build check sent it back once`);
        const again = runClaude(cfg, root, ['-p', objections, '--resume', run.sessionId]);
        record.costUsd += again.costUsd ?? 0;
        record.durationMs += again.durationMs ?? 0;
        if (again.problem) run = { ...run, problem: again.problem };
        else {
          const still = stopCheck(root, sessionId, again.message);
          if (still) warning = `the end-of-build check still objected after one send-back:\n${still}`;
        }
      } else if (objections) warning = `the end-of-build check objected:\n${objections}`;
    }
    rmSync(notePath(sessionId, root), { force: true });
    // A session that left the sprint branch: go back, so the undo below can only touch this branch.
    const on = git(root, 'branch', '--show-current').out;
    if (on !== cfg.branch) git(root, 'switch', '-q', '-f', cfg.branch);
    if (git(root, 'branch', '--show-current').out !== cfg.branch) {
      // Could not get back (the branch is gone, a rebase is half done…): touch nothing, keep current.json.
      record.outcome = 'halted';
      record.reason = `the session left the sprint branch ${cfg.branch} (it ended on ${on || 'a detached HEAD'}) and the script could not switch back, so it stopped the sprint without undoing anything`;
      return record;
    }
    reason = run.problem ?? (on !== cfg.branch ? `the session left the sprint branch (it ended on ${on || 'a detached HEAD'})` : judge(cfg, root, entry, base));
    const denied = [...(run.denied ?? [])];
    if (reason && denied.length) reason += ` (Claude Code also refused ${denied.length} tool call${denied.length === 1 ? '' : 's'} under the ${cfg.permissionMode} permission mode: ${[...new Set(denied)].join(', ')})`;
    appendFileSync(join(dir, 'log.jsonl'), JSON.stringify({ branch: cfg.branch, title, file, attempt, kept: !reason, reason, costUsd: run.costUsd ?? 0, at: new Date().toISOString() }) + '\n');
    if (!reason) {
      Object.assign(record, { outcome: 'built', commit: head(root).slice(0, 7), warning });
      break;
    }
    say(`[${n}/${total}] ${title}: attempt ${attempt} not kept: ${reason.split('\n')[0]}`);
    undo(root, base, cfg.branch);
  }
  if (record.outcome === 'stopped') {
    record.reason = reason;
    const date = new Date().toISOString().slice(0, 10);
    const why = reason.split('\n')[0].replace(/[\s:]+$/, '');
    const path = join(root, '.planning', file);
    const md = addLineToItem(readOr(path), title, `Stopped: ${date}, by the sprint after ${record.attempts} attempt${record.attempts === 1 ? '' : 's'}. Nothing from them was kept. The last one failed because ${why}`, { bugs: file === 'BUGS.md' });
    if (md) {
      writeFileSync(path, md);
      // Signal's own record of its own file: the project's commit hooks and signing are not for it.
      const c = git(root, '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', `Sprint: stop "${title}"`, '--', path);
      if (c.ok) record.commit = head(root).slice(0, 7);
      else {
        // Left there, it would count as the next item's uncommitted change, and cost it its work.
        undo(root, base, cfg.branch);
        record.warning = `its \`Stopped:\` line could not be committed, so it was not written (${c.err.split('\n')[0] || 'no reason given'})`;
      }
    }
  }
  rmSync(join(dir, 'current.json'), { force: true });
  appendFileSync(join(dir, 'log.jsonl'), JSON.stringify({ branch: cfg.branch, title, file, final: record.outcome, record }) + '\n');
  return record;
}

/** The end-of-sprint summary, from this branch's log. */
export function summary(root, branch) {
  const rows = readLog(root).filter((l) => l.branch === branch && l.final).map((l) => l.record);
  if (!rows.length) return 'Sprint: nothing was built or stopped.';
  const money = (x) => `$${x.toFixed(2)}`;
  const mins = (ms) => `${Math.round(ms / 60_000)} min`;
  const lines = rows.map(
    (r) =>
      `- ${r.outcome === 'built' ? 'BUILT  ' : 'STOPPED'} ${r.title}${r.file === 'BUGS.md' ? ' (BUGS.md)' : ''} (${r.attempts} attempt${r.attempts === 1 ? '' : 's'}, ${mins(r.durationMs)}, ${money(r.costUsd)}${r.commit ? `, ${r.commit}` : ''})` +
      (r.warning ? `\n  Check this one: ${r.warning.split('\n').join('\n  ')}` : '') +
      (r.reason ? `\n  Why: ${r.reason.split('\n')[0]}` : ''),
  );
  const cost = rows.reduce((s, r) => s + r.costUsd, 0);
  const built = rows.filter((r) => r.outcome === 'built').length;
  return `Sprint on branch ${branch}: ${built} built, ${rows.length - built} stopped, ${money(cost)} in all.\n${lines.join('\n')}\nNothing was pushed or merged. Review the branch, then open a pull request when you are happy with it. ` +
    'Each built item stays open with its `Built:` line; the next /sig:build or sprint crosses it off once the branch is merged into main.';
}

/**
 * Run a sprint in the project at `cwd`.
 * @returns {{ok: boolean, text: string}}
 */
export function runSprint(cwd, opts = {}, say = () => {}) {
  const cfg = { ...DEFAULTS, ...opts, claude: opts.claude ?? process.env.SIGNAL_SPRINT_CLAUDE ?? 'claude' };
  const root = findRecordsRoot(cwd);
  if (!root) return { ok: false, text: 'No .planning/BACKLOG.md in this project (or it is not a git repository).' };
  const v = spawnSync(cfg.claude, ['--version'], { env: childEnv(), encoding: 'utf8' });
  if (v.error || v.status !== 0) return { ok: false, text: `Claude Code was not found as \`${cfg.claude}\`.` };
  const branchNow = git(root, 'branch', '--show-current').out;
  if (!branchNow) return { ok: false, text: 'The project is not on a branch (detached HEAD). Check out a branch first.' };

  // An interrupted run: its item starts again from that item's start commit. Whatever is on top of
  // that commit may be the interrupted session's half-done work or the person's own, and the script
  // cannot tell them apart, so it throws it away only when told to.
  const currentPath = join(stateDir(root), 'current.json');
  if (existsSync(currentPath)) {
    let cur = null;
    try {
      cur = JSON.parse(readFileSync(currentPath, 'utf8'));
    } catch {
      /* unreadable: treat as absent */
    }
    const branchExists = cur?.branch && git(root, 'rev-parse', '--verify', '-q', `refs/heads/${cur.branch}`).ok;
    const decided = cur && readLog(root).some((l) => l.branch === cur.branch && itemKey(l) === itemKey(cur) && (l.final || l.kept));
    if (cur && branchExists && !decided && cur.branch !== branchNow)
      return {
        ok: false,
        text: `A sprint was interrupted on branch ${cur.branch}, while building "${cur.title}". Switch to that branch and run the same command again to carry it on. To abandon it instead, delete ${currentPath}.`,
      };
    if (cur && branchExists && !decided && cur.base && !git(root, 'merge-base', '--is-ancestor', cur.base, 'HEAD').ok)
      return {
        ok: false,
        text: `A sprint was interrupted while building "${cur.title}", and the commit it started from (${String(cur.base).slice(0, 7)}) is no longer in ${branchNow}. Check the branch by hand; to abandon the interrupted item, delete ${currentPath}.`,
      };
    if (cur && branchExists && !decided && cur.branch === branchNow && branchNow.startsWith('sprint/') && cur.base) {
      const commits = git(root, 'log', '--oneline', `${cur.base}..HEAD`).out.split('\n').filter(Boolean);
      const changed = dirtyFiles(root);
      if ((commits.length || changed.length) && !cfg.discardInterrupted)
        return {
          ok: false,
          text:
            `The sprint was interrupted while building "${cur.title}". On top of the commit it started from (${cur.base.slice(0, 7)}) there is:\n` +
            [...commits.map((c) => `commit ${c}`), ...changed].slice(0, 15).join('\n') +
            '\nIf that is the unfinished attempt, run the same command again with --discard-interrupted to throw it away and carry on. ' +
            'If any of it is yours, move it to another branch or stash it first.',
        };
      if (commits.length || changed.length) undo(root, cur.base, branchNow);
      say(`Continuing the sprint on ${branchNow}: "${cur.title}" was interrupted and starts again from ${cur.base.slice(0, 7)}.`);
    }
    rmSync(currentPath, { force: true });
  }

  const dirty = dirtyFiles(root);
  if (dirty.length) return { ok: false, text: `The project has uncommitted changes. Commit or stash them first; a sprint throws away failed attempts, so it starts only from a clean tree:\n${dirty.slice(0, 10).join('\n')}` };

  const test = resolveTestCommand(root, cfg.testCommand);
  if (!test) return { ok: false, text: 'No test command found. Run again with --test "<the command that runs your tests>".' };
  cfg.testCommand = test.command;

  const finished = new Set(readLog(root).filter((l) => l.branch === branchNow && l.final).map(itemKey));
  const { items, skipped } = chooseItems(recordsText(root), cfg.titles ?? [], branchNow.startsWith('sprint/') ? finished : new Set());
  for (const s of skipped) say(`Skipped ${s}`);
  if (!items.length) {
    if (branchNow.startsWith('sprint/') && finished.size) return { ok: true, text: summary(root, branchNow) };
    return { ok: false, text: 'No item to build: none is open with a `Picked:` line. Size them first with /sig:sprint.' };
  }
  // A failed attempt is undone with git, which cannot undo a file it does not track.
  const untracked = [...new Set(items.map((e) => join('.planning', e.file)))].filter((f) => !git(root, 'ls-files', '--error-unmatch', '--', f).ok);
  if (untracked.length) return { ok: false, text: `${untracked.join(' and ')} is not in git (ignored, perhaps), so a failed attempt could not be undone. Add it to git and commit it, then run this again.` };
  const run = items.slice(0, cfg.maxItems);
  if (items.length > run.length) say(`Building the first ${run.length} of ${items.length} items (--max-items ${cfg.maxItems}).`);

  const t = runTestsOnce(cfg, root);
  if (!t.passed) return { ok: false, text: `The tests already fail before the sprint starts (\`${cfg.testCommand}\`). Fix them first, or every item would be thrown away:\n${t.tail}` };
  const leftBehind = dirtyFiles(root);
  if (leftBehind.length) {
    return { ok: false, text: `Running the tests (\`${cfg.testCommand}\`) leaves files changed or new, so every attempt would be thrown away as uncommitted work. Add them to .gitignore, or make the tests clean up after themselves:\n${leftBehind.slice(0, 10).join('\n')}` };
  }

  if (!branchNow.startsWith('sprint/')) {
    const day = new Date().toISOString().slice(0, 10);
    let name = `sprint/${day}`;
    for (let i = 2; git(root, 'rev-parse', '--verify', '-q', `refs/heads/${name}`).ok; i++) name = `sprint/${day}-${i}`;
    const sw = git(root, 'switch', '-q', '-c', name);
    if (!sw.ok) return { ok: false, text: `Could not create the sprint branch ${name}: ${sw.err}` };
    // A log left by an earlier, deleted branch of the same name is not this sprint's.
    const logPath = join(stateDir(root), 'log.jsonl');
    writeFileSync(logPath, readLog(root).filter((l) => l.branch !== name).map((l) => JSON.stringify(l) + '\n').join(''));
    say(`Working on a new branch, ${name}, made from ${branchNow}.`);
    cfg.branch = name;
  } else cfg.branch = branchNow;

  // Cross off what is already on main, once, before the first item's start commit is taken.
  const crossed = report(crossOff(root));
  if (crossed) say(crossed.trimEnd());

  for (const [i, e] of run.entries()) {
    // An earlier item's session may have built this one too, or reworded it.
    const now = findEntry(recordsText(root), e.title, e.file);
    if (!now || now.done || now.built) {
      say(`Skipped "${e.title}": ${now ? 'it was built with an earlier item of this sprint' : `it is no longer in ${e.file} under that title`}`);
      continue;
    }
    const r = buildItem(cfg, root, now, i + 1, run.length, say);
    if (r.outcome === 'halted') return { ok: false, text: `${summary(root, cfg.branch)}\n\nThe sprint stopped at "${r.title}": ${r.reason}.` };
  }
  return { ok: true, text: summary(root, cfg.branch) };
}

const USAGE = `usage: node sprint.js [options] ["<item title>" ...]
  With no titles, builds every open item in BACKLOG.md and bug in BUGS.md that has a Picked: line,
  the backlog first, each in file order.
  --retries <n>          attempts after the first (default ${DEFAULTS.retries})
  --max-items <n>        build at most this many items (default ${DEFAULTS.maxItems})
  --minutes <n>          stop a session after this many minutes (default ${DEFAULTS.minutes})
  --budget-usd <amount>  stop a session after it spends this much (default: no limit)
  --test "<cmd>"         the command that runs the tests (default: found from the project)
  --permission-mode <m>  Claude Code permission mode for the sessions (default ${DEFAULTS.permissionMode})
  --discard-interrupted  throw away the unfinished work of an interrupted run and carry on`;

/** @returns {object|string} options, or a usage error */
export function parseArgs(argv) {
  const o = { titles: [] };
  const num = { '--retries': 'retries', '--max-items': 'maxItems', '--minutes': 'minutes', '--budget-usd': 'budgetUsd' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return USAGE;
    if (a === '--discard-interrupted') {
      o.discardInterrupted = true;
      continue;
    }
    if (a in num) {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n < 0) return `${a} needs a number.\n${USAGE}`;
      o[num[a]] = n;
    } else if (a === '--test' || a === '--permission-mode') {
      const val = argv[++i];
      if (!val) return `${a} needs a value.\n${USAGE}`;
      o[a === '--test' ? 'testCommand' : 'permissionMode'] = val;
    } else if (a.startsWith('--')) return `Unknown option ${a}.\n${USAGE}`;
    else o.titles.push(a);
  }
  return o;
}

function isMain() {
  try {
    return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}
if (isMain()) {
  const o = parseArgs(process.argv.slice(2));
  if (typeof o === 'string') {
    console.error(o);
    process.exitCode = 2;
  } else {
    const r = runSprint(process.cwd(), o, (l) => console.log(l));
    console.log(r.text);
    process.exitCode = r.ok ? 0 : 1;
  }
}
