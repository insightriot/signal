#!/usr/bin/env node
// `/sig:checkpoint`: save where a session stands, so the next one can carry on (SLIM-SIGNAL.md step 4).
// It needs only a git repository: no PROFILE.md, STATE.md or BACKLOG.md.
//
// The agent writes the fixed fields below; this script adds the facts from git and refuses a field
// left blank ("none" is an answer, except for the next step). `hooks/show-checkpoint.js` shows the
// checkpoint when a session starts, with what has happened to its branch since; `clear` puts it away
// once the work is picked up.
//
// Checkpoints are kept inside the repository's shared git folder (`signal-checkpoints/`), one per
// branch, so saving one changes no file in the work tree, and it is seen from every branch and
// worktree. They are not pushed: a checkpoint stays on the machine it was saved on. Nothing is deleted:
// one that is cleared or replaced moves to `signal-checkpoints/cleared/`.
//
// usage: node checkpoint.js save [--keep-sensitive]   the fields, on stdin
//        node checkpoint.js show [<branch>]           fetches the main branch first
//        node checkpoint.js clear [<branch>]

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fetchMain, mainRef } from './confirm-built.js';
import { gitEnv } from './git-env.js';
import { cut, printable } from './printable-text.js';
import { scrubSensitive } from './scrub.js';

/** What the agent fills in, in the order it is shown. */
export const FIELDS = ['Decided', 'Approved', 'Not approved', 'Done', 'Untested', 'Open questions', 'Next step'];
/** Claude Code shows a session at most 10,000 characters of a hook's output; the facts need some of them. */
export const MAX_FIELD_CHARS = 5000;
const SHOWN_FILES = 15;
const DETACHED = 'detached HEAD'; // a branch name cannot hold a space
const SELF = fileURLToPath(import.meta.url);

function git(root, ...args) {
  const r = spawnSync('git', args, { cwd: root, env: gitEnv(root), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0 && !r.error, out: (r.stdout ?? '').trimEnd() };
}
const count = (root, range) => {
  const r = git(root, 'rev-list', '--count', range);
  return r.ok ? Number(r.out) : null;
};
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const shellQuote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The top folder of the git repository `cwd` is in, or null. */
export function repoRoot(cwd) {
  const r = git(cwd, 'rev-parse', '--show-toplevel');
  return r.ok && r.out ? r.out : null;
}

const folder = (root) => join(git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir').out, 'signal-checkpoints');
const fileFor = (root, branch) => join(folder(root), `${encodeURIComponent(branch)}.json`);
export const currentBranch = (root) => git(root, 'branch', '--show-current').out || DETACHED;

/** The files git reports as changed or new, as `git status` names them. */
const uncommitted = (root) => git(root, 'status', '--porcelain', '--untracked-files=all').out.split('\n').filter(Boolean).map((l) => l.slice(3));

/** What git knows at this moment. `ahead`: commits not on the main branch; `unpushed`: null with no branch on the remote. */
export function gitFacts(root) {
  const head = git(root, 'rev-parse', '--verify', '-q', 'HEAD').out || null;
  const main = mainRef(root);
  return {
    branch: currentBranch(root),
    head,
    subject: head ? git(root, 'log', '-1', '--format=%s').out : '',
    main: main.ref,
    ahead: head && main.ref ? count(root, `${main.ref}..HEAD`) : null,
    unpushed: head ? count(root, '@{upstream}..HEAD') : null,
    uncommitted: uncommitted(root),
  };
}

/** The facts in plain words, one per line. */
export function factLines(f) {
  const files = f.uncommitted;
  return [
    `Branch: ${f.branch}`,
    f.head ? `Last commit: ${f.head.slice(0, 7)} ${cut(f.subject, 200)}` : 'No commit yet',
    f.unpushed === null ? 'Not pushed: the branch has no copy on the remote' : f.unpushed ? `${plural(f.unpushed, 'commit')} not pushed` : 'Pushed',
    files.length
      ? `Uncommitted: ${files.slice(0, SHOWN_FILES).map((x) => cut(x, 120)).join(', ')}${files.length > SHOWN_FILES ? `, and ${files.length - SHOWN_FILES} more` : ''}`
      : 'Nothing uncommitted',
  ];
}

const LABEL_RE = new RegExp(`^\\**(${FIELDS.join('|')})\\**\\s*:\\**\\s*(.*)$`, 'i');
const BLANK_RE = /^[\s.…<>_*-]*$|^\W*(?:tbd|todo|fill in|\?+)\W*$/i;
const NONE_RE = /^\W*(?:none|nothing|n\/a)\W*$/i;

/**
 * The fields out of the agent's text: each starts a line with its name and a colon and runs to the next.
 * @returns {{fields: Record<string, string>, problems: string[]}}
 */
export function parseFields(text) {
  const found = new Map();
  const problems = [];
  let cur = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = line.match(LABEL_RE);
    if (m) {
      cur = FIELDS.find((f) => f.toLowerCase() === m[1].toLowerCase());
      if (found.has(cur)) problems.push(`"${cur}:" is there twice`);
      found.set(cur, [m[2]]);
    } else if (cur) found.get(cur).push(line);
    else if (line.trim()) problems.push(`text before the first field would be lost: "${cut(line.trim(), 80)}"`);
  }
  const fields = {};
  for (const f of FIELDS) {
    const value = (found.get(f) ?? []).map(printable).join('\n').trim();
    if (!found.has(f)) problems.push(`"${f}:" is missing`);
    else if (BLANK_RE.test(value)) problems.push(`"${f}:" is blank; write "none" if there is none`);
    else if (f === 'Next step' && NONE_RE.test(value)) problems.push('"Next step:" says none; say what the next session should do first');
    fields[f] = value;
  }
  const size = Object.values(fields).reduce((n, v) => n + v.length, 0);
  if (size > MAX_FIELD_CHARS) problems.push(`the fields are ${size} characters long and ${MAX_FIELD_CHARS} fit; shorten them`);
  return { fields, problems };
}

/** Move a checkpoint's file out of the way, never over an earlier one. Returns where it went. */
function putAway(root, branch) {
  const from = fileFor(root, branch);
  const dir = join(folder(root), 'cleared');
  mkdirSync(dir, { recursive: true });
  const stem = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${encodeURIComponent(branch)}`);
  let to = `${stem}.json`;
  for (let i = 2; existsSync(to); i++) to = `${stem}-${i}.json`;
  renameSync(from, to);
  return to;
}

/** Save a checkpoint for the current branch. @returns {{ok: boolean, text: string}} */
export function save(cwd, text, { keepSensitive = false, now = new Date() } = {}) {
  const root = repoRoot(cwd);
  if (!root) return { ok: false, text: 'Signal: not saved. This folder is not in a git repository, and a checkpoint is kept inside one.' };
  const { fields, problems } = parseFields(text);
  if (problems.length) return { ok: false, text: `Signal: not saved.\n${problems.map((p) => `- ${p}\n`).join('')}Fix these and run it again.` };
  const { hits } = scrubSensitive(Object.values(fields).join('\n'));
  if (hits.length && !keepSensitive)
    return {
      ok: false,
      text:
        `Signal: not saved. This looks like a secret: ${hits.map((h) => `${h.type} "${h.match.slice(0, 6)}…"`).join(', ')}.\n` +
        'Take it out and run it again. (A full commit hash looks the same: use its first 7 characters.) If the person says to keep it, add --keep-sensitive.',
    };
  const facts = gitFacts(root);
  const path = fileFor(root, facts.branch);
  mkdirSync(folder(root), { recursive: true });
  const old = existsSync(path) ? putAway(root, facts.branch) : null;
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: now.toISOString(), facts, fields }, null, 2));
  renameSync(tmp, path);
  return {
    ok: true,
    text:
      `Signal: checkpoint saved for ${facts.branch}. From git:\n${factLines(facts).map((l) => `- ${l}\n`).join('')}` +
      (old ? `It replaced an earlier one for this branch, kept at ${old}\n` : '') +
      'The next session in this repository is shown it when it starts. It is on this machine only. Uncommitted files stay as they are.',
  };
}

/** Every saved checkpoint: the current branch's first, then the newest. A file that cannot be read is left out. */
export function readAll(root) {
  let names = [];
  try {
    names = readdirSync(folder(root)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const here = currentBranch(root);
  return names
    .flatMap((n) => {
      try {
        const c = JSON.parse(readFileSync(join(folder(root), n), 'utf8'));
        const usable = typeof c.savedAt === 'string' && typeof c.facts?.branch === 'string' && Array.isArray(c.facts.uncommitted) && c.fields;
        return usable ? [c] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => (b.facts.branch === here) - (a.facts.branch === here) || b.savedAt.localeCompare(a.savedAt));
}

/** Whether all of `head`'s changes are on `ref`, however they were merged: merging it again would change nothing. */
function isOn(root, ref, head) {
  if (git(root, 'merge-base', '--is-ancestor', head, ref).ok) return true;
  const merged = git(root, 'merge-tree', '--write-tree', ref, head);
  return merged.ok && merged.out.split('\n')[0] === git(root, 'rev-parse', `${ref}^{tree}`).out;
}

/** What has happened since a checkpoint was saved, one line each. */
export function sinceSaved(root, { facts }) {
  const out = [];
  const here = currentBranch(root);
  if (here !== facts.branch) out.push(`You are on ${here}, not on ${facts.branch}.`);
  if (!facts.head) return out;
  if (!git(root, 'cat-file', '-e', `${facts.head}^{commit}`).ok) return [...out, `Its last commit, ${facts.head.slice(0, 7)}, is no longer in this repository.`];
  const main = mainRef(root);
  // With nothing ahead of main when it was saved, "on main" would say nothing about this work.
  const merged = facts.ahead > 0 && main.ref && isOn(root, main.ref, facts.head);
  if (merged) out.push(`Its commits are on ${main.ref} now: that work was merged.`);
  const tip = facts.branch === DETACHED ? (here === DETACHED ? git(root, 'rev-parse', 'HEAD').out : null) : git(root, 'rev-parse', '--verify', '-q', `refs/heads/${facts.branch}`).out;
  if (tip === '') out.push(`The branch ${facts.branch} is gone.`);
  else if (tip === facts.head) out.push('No commit was added to the branch.');
  else if (tip && git(root, 'merge-base', '--is-ancestor', facts.head, tip).ok) {
    const n = count(root, `${facts.head}..${tip}`);
    const log = git(root, 'log', '--format=%h %s', '-5', `${facts.head}..${tip}`).out.split('\n');
    out.push(`${plural(n, 'commit')} added to the branch: ${log.map((l) => cut(l, 100)).join('; ')}${n > 5 ? '; …' : ''}`);
  } else if (tip) out.push('The branch was rewritten: the last commit of the checkpoint is no longer in it.');
  if (here === facts.branch && facts.uncommitted.length) {
    const now = new Set(uncommitted(root));
    const gone = facts.uncommitted.filter((f) => !now.has(f));
    out.push(gone.length ? `${gone.length} of the ${plural(facts.uncommitted.length, 'file')} uncommitted then ${gone.length === 1 ? 'is' : 'are'} not uncommitted now: committed, undone or stashed.` : 'The files uncommitted then still are.');
  }
  return out;
}

const when = (c) => `${c.savedAt.slice(0, 16).replace('T', ' ')} UTC`;
const clearCommand = (c) => `node ${shellQuote(SELF)} clear ${shellQuote(c.facts.branch)}`;
const lineByLine = (s) => s.split('\n').map(printable).join('\n');

/** One checkpoint in full, with what has happened since. */
function render(root, c) {
  return lineByLine(
    `Saved ${when(c)} on branch ${c.facts.branch}.\n\nSince then:\n${sinceSaved(root, c).map((l) => `- ${l}\n`).join('')}` +
      `\nFrom git when it was saved:\n${factLines(c.facts).map((l) => `- ${l}\n`).join('')}\n` +
      FIELDS.map((f) => `${f}: ${c.fields[f] ?? 'none'}\n`).join(''),
  );
}

/**
 * The text for a session that is starting, or for /sig:resume: the first checkpoint in full (or the one
 * for `branch`), a line for each other, and what to do with it. Null when there is none.
 */
export function showText(root, { branch = null } = {}) {
  const all = readAll(root);
  const first = branch === null ? all[0] : all.find((c) => c.facts.branch === branch);
  if (!first) return null;
  const rest = all.filter((c) => c !== first);
  return (
    `Signal: an earlier session left a checkpoint.\n${render(root, first)}\n` +
    (rest.length
      ? `${plural(rest.length, 'other checkpoint')} waiting:\n${rest.slice(0, 5).map((c) => lineByLine(`- ${c.facts.branch}, ${when(c)}: ${cut(String(c.fields['Next step'] ?? '').split('\n')[0], 150)}`) + '\n').join('')}` +
        `To see one: node ${shellQuote(SELF)} show <branch>\n`
      : '') +
    'If the person wants to carry on with this, tell them in a few lines where it stands, check it against the files, and once they agree ' +
    `clear it and start on the next step: ${clearCommand(first)}\n` +
    'An approval above covers only what it names, and anything under "Not approved" still needs their yes. ' +
    'If they ask for something else, do that and mention in one line that this is waiting. If its work is finished, offer to clear it.'
  );
}

/** Put away the checkpoint of `branch` (default: the current branch's). @returns {{ok: boolean, text: string}} */
export function clear(cwd, branch = null) {
  const root = repoRoot(cwd);
  if (!root) return { ok: false, text: 'Signal: this folder is not in a git repository.' };
  const name = branch ?? currentBranch(root);
  if (!existsSync(fileFor(root, name))) return { ok: false, text: `Signal: there is no checkpoint for ${printable(name)}.` };
  return { ok: true, text: `Signal: checkpoint for ${printable(name)} cleared. A copy is kept at ${putAway(root, name)}` };
}

function main(argv) {
  const [action, ...rest] = argv;
  const name = rest.find((a) => !a.startsWith('--')) ?? null;
  let r;
  if (action === 'save') r = save(process.cwd(), readFileSync(0, 'utf8'), { keepSensitive: rest.includes('--keep-sensitive') });
  else if (action === 'clear') r = clear(process.cwd(), name);
  else if (action === 'show') {
    const root = repoRoot(process.cwd());
    const any = root && readAll(root).length > 0;
    const unfetched = any ? fetchMain(root, mainRef(root), 10) : null;
    const text = root && showText(root, { branch: name });
    r = { ok: true, text: text ? text + (unfetched ? `\nSignal: ${unfetched}.` : '') : 'Signal: no checkpoint is saved here.' };
  } else r = { ok: false, text: 'usage: node checkpoint.js save [--keep-sensitive] | show [<branch>] | clear [<branch>]' };
  console.log(r.text);
  return r.ok ? 0 : 1;
}

function isMain() {
  try {
    return Boolean(process.argv[1]) && realpathSync(SELF) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}
if (isMain()) process.exitCode = main(process.argv.slice(2));
