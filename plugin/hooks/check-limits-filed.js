#!/usr/bin/env node
// Stop hook: after a build, check that the limits the agent named were filed
// (`.planning/SLIM-SIGNAL.md`, piece 5). It runs only in a session where `show-open-items.js`
// matched a backlog entry, so an ordinary conversation is never checked.
//
// It sends the agent back once (exit 2, the reason on stderr) when its final message names limits
// or follow-ups and neither of these holds:
// - a new open entry was added to `.planning/BACKLOG.md` or `BUGS.md` since the build started;
// - the entry being built is still open, not built, and now carries those limits.
// When the entry was marked built or done with the limits written inside it, the message says so:
// a finished entry is crossed off, and the limits go with it (Step 3 runs 2 and 3).
// It also sends the agent back when it crossed off the item itself: `/sig:build` adds a `Built:` line
// and leaves the heading open, and `confirm-built.js` strikes it once the work is on the main branch.
// It no longer checks that each item the before-check showed has a line of its own: in runs 8 and 9
// that send-back gained 3 items and wrongly returned 21 already answered; the before-build request for
// one line per item did the work.
// And it shows the standing rules ("never", "always", "only when" sentences) of the AGENTS.md and
// CLAUDE.md files in the folders the build changed, as they stood when the build started, and asks
// the agent to say which ones its change affects (Step 3 runs 3 and 5: a later feature reversed an
// earlier feature's recorded rule without saying so, and its tests still passed because they checked
// one field and the change added another route). A rule sentence the agent rewrote is not shown.
//
// It also holds the build to the item's shape (piece 1): when the item has a `Files:` list, each changed
// file outside it must be named in the final message; when the build changed code and the item still
// has no `Files:` and `Checks:`, it asks for them; and each check must name a test file the build changed,
// or say it is not testable by code (run 12: a check can be written and never tested).
//
// When the item was split into slices, every check of the size picked must be in one of them
// (`splitState`). `start-build.js --split` checks this when they are filed; a sprint sizes its items with
// this hook off, so a check lost there is caught here, when slice 1 is built.
//
// With sizes drafted and none picked, a turn that changed no code is the agent asking the person to
// pick: it passes and the note is kept for the reply; one that changed code is sent back.
//
// It sends the agent back at most once per build. Second stop (`stop_hook_active`), no note, or
// anything it cannot read: the stop happens.

import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import { checkFiled, findRecord, namesFile, outsideFiles, shapeOf, SLICE_TAG_RE, splitObjections, splitState, untestedChecks } from '../tools/lib/open-items.js';
import { gitEnv } from '../tools/lib/git-env.js';
import { changeSince, findRecordsRoot, notePath, recordsText, rulesAtBase } from './records-root.js';

/** The last assistant text in a transcript, for a Claude Code that does not send `last_assistant_message`. */
function lastFromTranscript(path) {
  const lines = readFileSync(path, 'utf8').trim().split('\n').reverse();
  for (const l of lines) {
    try {
      const m = JSON.parse(l)?.message;
      if (m?.role !== 'assistant') continue;
      const text = (Array.isArray(m.content) ? m.content : []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      if (text) return text;
    } catch {
      // A line that is not JSON: skip it.
    }
  }
  return '';
}

/** Whether the note's item has sizes drafted and none picked (its note is kept for the person's reply). */
function drafted(root, path) {
  try {
    const note = JSON.parse(readFileSync(path, 'utf8'));
    const e = findRecord(recordsText(root), note.title, note.file);
    return Boolean(e && shapeOf(e.body).drafted);
  } catch {
    return false;
  }
}

/**
 * Whether anything outside this project's .planning/ changed since `base`: in the working tree,
 * untracked, or in a commit on a local branch (a build committed on a branch the session then left).
 * The whole repository counts, so a project in a subfolder sees a change elsewhere in it. Commits a
 * fetch brought, and commits other branches had before the build (`tips`), are not this build's. A
 * `git pull` into a local branch during the session still counts: the check then runs, as before.
 */
function builtSince(root, base, tips = []) {
  const git = (...a) => spawnSync('git', a, { cwd: root, env: gitEnv(root), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const where = ['--', ':/', ':(exclude).planning'];
  const diff = git('diff', '--name-only', base, ...where);
  const added = git('ls-files', '--others', '--exclude-standard', ...where);
  // Tips go on stdin: a repository with many branches would pass the argument-size limit.
  const commits = spawnSync('git', ['log', '--stdin', '--branches', '--format=%H', '-1', ...where], {
    cwd: root,
    input: [`^${base}`, ...tips.map((t) => `^${t}`)].join('\n') + '\n',
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: gitEnv(root),
  });
  // If git cannot answer, count it as built: the check runs, as it did before.
  if (diff.status !== 0 || added.status !== 0 || commits.status !== 0) return true;
  return Boolean(diff.stdout.trim() || added.stdout.trim() || commits.stdout.trim());
}

/** Whether the note's item is now done, or has a Built: line it did not have before. */
function finishedNow(note, after) {
  const find = (md) => findRecord(md, note.title, note.file);
  const was = find(note.records ?? '');
  const now = find(after);
  if (!now) return true;
  return (now.done && !was?.done) || now.builtLines.some((l) => !(was?.allBuiltLines ?? []).includes(l));
}

function main() {
  let event;
  try {
    event = JSON.parse(readFileSync(0, 'utf-8'));
  } catch {
    return 0;
  }
  if (event?.hook_event_name !== 'Stop' || typeof event.session_id !== 'string') return 0;
  const cwd = typeof event.cwd === 'string' && isAbsolute(event.cwd) ? event.cwd : process.cwd();
  const root = findRecordsRoot(cwd);
  if (!root) return 0;
  // Sent back once already: let the stop happen, and check this build no more.
  if (event.stop_hook_active) {
    if (!drafted(root, notePath(event.session_id, root))) rmSync(notePath(event.session_id, root), { force: true });
    return 0;
  }
  let note;
  try {
    note = JSON.parse(readFileSync(notePath(event.session_id, root), 'utf8'));
  } catch {
    return 0;
  }
  // Nothing was built: no file outside .planning/ changed since the note, and the item was not marked
  // done or given a Built: line. A session that only filed or talked about an item it named (a
  // /sig:add of an open item, in a real run) is not a build, and sending it back buries its answer.
  // The note goes too: kept, a later prompt about other work would be checked against this item
  // (found by review). A later prompt that names the item leaves a new note.
  if (note.base && !builtSince(root, note.base, Array.isArray(note.tips) ? note.tips : []) && !finishedNow(note, recordsText(root))) {
    if (!drafted(root, notePath(event.session_id, root))) rmSync(notePath(event.session_id, root), { force: true });
    return 0;
  }
  const message =
    typeof event.last_assistant_message === 'string' ? event.last_assistant_message : event.transcript_path ? lastFromTranscript(event.transcript_path) : '';
  const after = recordsText(root);
  const r = checkFiled({ message, before: note.records, after, targetTitle: note.title, targetFile: note.file, items: Array.isArray(note.items) ? note.items : [] });
  const change = note.base && Array.isArray(note.items) ? changeSince(root, note.base) : { files: [] };
  const rules = note.base && change.files.length ? rulesAtBase(root, note.base, change.files).filter((x) => x.kept) : [];
  // The item as it stands now: shaped during the build, its Files: list against what changed.
  const target = findRecord(after, note.title, note.file);
  const file = note.file ?? 'BACKLOG.md';
  const shape = target ? shapeOf(target.body) : { files: [], checks: [], drafted: false };
  // Sizes drafted and no code yet: the turn ends to ask the person. Keep the note for their reply.
  if (shape.drafted && !change.files.length && r.ok) return 0;
  const unshaped = Boolean(note.base && target && change.files.length && !(shape.files.length && shape.checks.length));
  const outside = shape.files.length ? outsideFiles(shape.files, change.files).filter((f) => !namesFile(message, f)) : [];
  const untested = !unshaped && change.files.length ? untestedChecks(shape.checks, change.files) : [];
  // The build crossed its own item off. Signal does that once the work is on the main branch.
  const was = findRecord(note.records ?? '', note.title, note.file);
  const struck = Boolean(target?.done && was && !was.done);
  const split = splitObjections(splitState(after, note.title, note.file) ?? {});
  if (r.ok && rules.length === 0 && !unshaped && outside.length === 0 && untested.length === 0 && !struck && !split) {
    rmSync(notePath(event.session_id, root), { force: true });
    return 0;
  }
  const parts = [];
  if (!r.ok)
    parts.push(
      `Signal: your final message names ${r.limits.length} limit${r.limits.length === 1 ? '' : 's'} or follow-up${r.limits.length === 1 ? '' : 's'}, and none is filed as an open item:\n` +
        r.limits.slice(0, 12).map((l) => `- ${l}\n`).join('') +
        (r.buried ? `They are written inside "${note.title}", which is now built and will be crossed off; nobody reads a finished item for open work, so they would be lost.\n` : '') +
        `File each one as its own open entry in .planning/BACKLOG.md (BUGS.md for a bug), or as bullets under one new open "${note.title} follow-ups" entry, and commit it. ` +
        `If a line above is not a real limit, say so in one line instead.\n`,
    );
  if (struck)
    parts.push(
      target.status && was.status && target.status.text !== was.status.text
        ? `Signal: you marked "${note.title}" finished in its \`**Status:**\` line. Signal does that itself, once the work is on the main branch. ` +
            `Put the line back to \`**Status:** ${was.status.text}\`, keep the \`Built:\` line under the bug, and commit.\n`
        : `Signal: you crossed off "${note.title}" in its heading. Signal crosses an item off itself, once its work is on the main branch. ` +
            `Put the heading back to \`${'#'.repeat(was.level)} ${was.heading}${SLICE_TAG_RE.test(was.heading) ? '' : (target.heading.match(SLICE_TAG_RE)?.[0] ?? '')}\`, keep the \`Built:\` line under it, and commit.\n`,
    );
  if (unshaped && shape.drafted)
    parts.push(
      `Signal: "${note.title}" has sizes drafted and none picked, and this build changed code. Say so in your final message, ` +
        `and add a \`Picked:\` line naming the size you built, with its \`Files:\` and \`Checks:\` under it.\n`,
    );
  else if (unshaped)
    parts.push(
      `Signal: "${note.title}" still has no \`Files:\` list and \`Checks:\` bullets in .planning/${file}. Write them in as they stand for what you built, ` +
        `and say in your final message that they were written after the build.\n`,
    );
  if (split) parts.push(`Signal: "${note.title}" was split into slices, and the split is not right yet. ${split}Fix it in .planning/${file} and commit.\n`);
  if (outside.length)
    parts.push(
      `Signal: your change touches ${outside.length} file${outside.length === 1 ? '' : 's'} outside the item's \`Files:\` list, and your final message does not name ${outside.length === 1 ? 'it' : 'them'}:\n` +
        outside.slice(0, 20).map((f) => `- ${f}\n`).join('') +
        (outside.length > 20 ? `(${outside.length - 20} more)\n` : '') +
        `Give each one a line saying why it was needed. Going outside the list is allowed; doing it without a word is not.\n`,
    );
  if (untested.length)
    parts.push(
      `Signal: ${untested.length} of the item's checks name${untested.length === 1 ? 's' : ''} no test file this build changed:\n` +
        untested.slice(0, 12).map((c) => `- ${c.length > 200 ? c.slice(0, 199) + '…' : c}\n`).join('') +
        `For each, write the test that does what it says and name its file in the check, in backticks, or write "not testable by code" in the check and why. ` +
        `A never, always or only check is always testable: plant a marker value and check every way out, logs and error reports included.\n`,
    );
  if (rules.length)
    parts.push(
      `Signal: these are the standing rules in the instruction files for the folders this build changed, as they stood before it:\n` +
        rules.slice(0, 20).map((x) => `- ${x.text.length > 400 ? x.text.slice(0, 399) + '…' : x.text} (${x.doc}, line ${x.line})\n`).join('') +
        (rules.length > 20 ? `(${rules.length - 20} more in those files)\n` : '') +
        `Check each against what you built, including any new route data now takes. If your change breaks or narrows one, say so in your final message and update that line. If it keeps them all, say that in one line.\n`,
    );
  process.stderr.write(parts.join('\n'));
  return 2;
}

try {
  process.exit(main());
} catch {
  process.exit(0);
}
