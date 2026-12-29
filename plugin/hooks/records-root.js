// The project whose records the slim checks read: the nearest folder at or above `cwd` that has a
// `.planning/BACKLOG.md`, up to the git top level. Unlike `project-root.js` it needs no STATE.md
// and no phase, so it works on a project that keeps plain `.md` records and nothing else. Also the
// per-session note the two checks share.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';

import { gitEnv } from '../tools/lib/git-env.js';
import { BUGS_MARK, governingDocs, parseEntries, relevantItems, renderBeforeBuild, ruleSentences, shownItems } from '../tools/lib/open-items.js';

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** @returns {string|null} the project folder */
export function findRecordsRoot(cwd) {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, env: gitEnv(cwd), encoding: 'utf8' });
  if (top.status !== 0) return null;
  const gitTop = real(top.stdout.trim());
  let dir = real(cwd);
  for (;;) {
    if (existsSync(join(dir, '.planning', 'BACKLOG.md'))) return dir;
    const rel = relative(gitTop, dir);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
    dir = dirname(dir);
  }
}

export const readOr = (p, fallback = '') => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return fallback;
  }
};

/** The records the checks compare: BACKLOG.md and BUGS.md, joined at `BUGS_MARK` (read back with `recordEntries`). */
export const recordsText = (root) => readOr(join(root, '.planning', 'BACKLOG.md')) + BUGS_MARK + readOr(join(root, '.planning', 'BUGS.md'));

/** Where the before-check leaves its note for the after-check, per session and project. */
export const notePath = (sessionId, root) =>
  join(tmpdir(), `signal-build-note-${createHash('sha256').update(`${sessionId}\0${root}`).digest('hex').slice(0, 16)}.json`);

/**
 * Where a session is marked as on `/sig:build` or `/sig:sprint` work, so `keep-executing.js` does not
 * send it into an old plan's tasks. Apart from the note, which the after-check removes as the same stop
 * happens. Keyed by session only: it is set before a project's records are found, or exist.
 */
export const markPath = (sessionId) =>
  join(tmpdir(), `signal-build-session-${createHash('sha256').update(sessionId).digest('hex').slice(0, 16)}`);
export const markBuildSession = (sessionId) => writeFileSync(markPath(sessionId), '');
export const unmarkBuildSession = (sessionId) => rmSync(markPath(sessionId), { force: true });
export const isBuildSession = (sessionId) => existsSync(markPath(sessionId));

/**
 * Start a build of `target`: leave the note the after-check reads (when there is a session id) and
 * return the text the agent is shown before it builds.
 */
export function startBuild(root, sessionId, target) {
  const bugs = parseEntries(readOr(join(root, '.planning', 'BUGS.md')), { bugs: true });
  // A bug's neighbours are the bugs in its own `## ` section (a flat bug has none), then any open bug naming its files.
  const same = target.file === 'BUGS.md' ? bugs : parseEntries(readOr(join(root, '.planning', 'BACKLOG.md')));
  const items = relevantItems(target, same, bugs);
  const file = target.file ?? 'BACKLOG.md';
  if (sessionId)
    writeFileSync(notePath(sessionId, root), JSON.stringify({ title: target.title, file, records: recordsText(root), base: headCommit(root), tips: branchTips(root), items: shownItems(items) }));
  return renderBeforeBuild({ ...target, file }, items);
}

/** The commit each local branch points at now: the end-of-build check counts only commits past these. */
export function branchTips(root) {
  const r = spawnSync('git', ['for-each-ref', '--format=%(objectname)', 'refs/heads'], { cwd: root, env: gitEnv(root), encoding: 'utf8' });
  return r.status === 0 ? [...new Set(r.stdout.split('\n').filter(Boolean))] : [];
}

/** The commit the build starts from, or null when there is none yet. */
export function headCommit(root) {
  const r = spawnSync('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root, env: gitEnv(root), encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** What the build changed since `base`, committed or not, leaving out the records themselves (.planning/ and *.md). */
export function changeSince(root, base) {
  const run = (...a) => {
    const r = spawnSync('git', ['diff', ...a, base, '--', '.', ':(exclude).planning', ':(exclude)*.md'], { cwd: root, env: gitEnv(root), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : '';
  };
  // New files not yet committed count too (a test written and not yet added).
  const r = spawnSync('git', ['ls-files', '--others', '--exclude-standard', '--full-name', '--', '.', ':(exclude).planning', ':(exclude)*.md'], { cwd: root, env: gitEnv(root), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const added = r.status === 0 ? r.stdout.split('\n').filter(Boolean) : [];
  return { files: [...new Set([...run('--name-only').split('\n').filter(Boolean), ...added])] };
}

/**
 * The rule sentences, as they stood at `base`, of the instruction files that govern `files` (paths
 * from the git top level, as `changeSince` gives them). Each carries whether the sentence is still in
 * the file now: one the agent rewrote or removed has been dealt with.
 * @returns {{doc:string, line:number, text:string, kept:boolean}[]}
 */
export function rulesAtBase(root, base, files) {
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: root, env: gitEnv(root), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : '';
  };
  const top = git('rev-parse', '--show-toplevel').trim();
  if (!top) return [];
  const docs = governingDocs(files, git('ls-tree', '-r', '--name-only', '--full-tree', base).split('\n').filter(Boolean));
  return docs.flatMap((doc) => {
    const now = readOr(join(top, doc)).replace(/\*\*/g, '');
    return ruleSentences(git('show', `${base}:${doc}`)).map((r) => ({ doc, ...r, kept: now.includes(r.text) }));
  });
}
