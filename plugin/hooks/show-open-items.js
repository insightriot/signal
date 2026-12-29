#!/usr/bin/env node
// UserPromptSubmit hook: before a build, show the agent the open problems beside the work
// (`.planning/SLIM-SIGNAL.md`, piece 2). When the prompt names a `.planning/BACKLOG.md` entry by its
// heading, it prints the rest of that entry's `##` section (open and done entries) and the open
// BUGS.md entries that name a file the section names. Claude Code adds a UserPromptSubmit hook's
// stdout to the context, so the agent has the items before it reads anything.
//
// It also leaves a note for `check-limits-filed.js`: the entry's title, the records' text and the
// commit at this moment, and the items it showed. At the end that hook checks the limits the agent
// names were filed, and that each shown item naming code the build changed was fixed or named.
//
// A later prompt in the same session that names no item (the person's reply picking a size) is taken
// as about the item the note names.
//
// It also marks a session given `/sig:build` or `/sig:sprint`, so `keep-executing.js` leaves it alone
// (`start-build.js` cannot for a sprint: sizing runs it with no session id). Going back to the plan with
// `/sig:execute`, `/sig:drive` or `/sig:resume` takes the mark away.
//
// Needs only a BACKLOG.md: no STATE.md, no phase. Anything it cannot read prints nothing.

import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { findTarget, parseEntries, titleOf } from '../tools/lib/open-items.js';
import { findRecordsRoot, markBuildSession, notePath, readOr, startBuild, unmarkBuildSession } from './records-root.js';

function sessionItem(path, entries) {
  try {
    const note = JSON.parse(readFileSync(path, 'utf8'));
    const title = String(note.title).toLowerCase();
    return entries.find((e) => e.item && titleOf(e.heading).toLowerCase() === title && e.file === (note.file ?? 'BACKLOG.md')) ?? null;
  } catch {
    return null;
  }
}

function main() {
  let event;
  try {
    event = JSON.parse(readFileSync(0, 'utf-8'));
  } catch {
    return 0;
  }
  if (event?.hook_event_name !== 'UserPromptSubmit' || typeof event.prompt !== 'string' || typeof event.session_id !== 'string') return 0;
  if (/^\s*\/sig:(build|sprint)\b/.test(event.prompt)) markBuildSession(event.session_id);
  else if (/^\s*\/sig:(execute|drive|resume)\b/.test(event.prompt)) unmarkBuildSession(event.session_id);
  const cwd = typeof event.cwd === 'string' && isAbsolute(event.cwd) ? event.cwd : process.cwd();
  const root = findRecordsRoot(cwd);
  if (!root) return 0;
  // `/sig:build` starts its own build (`start-build.js`), matching loose words; don't start it twice.
  if (/^\s*\/sig:build\b/.test(event.prompt)) return 0;
  const backlog = parseEntries(readOr(join(root, '.planning', 'BACKLOG.md'))).map((e) => ({ ...e, file: 'BACKLOG.md' }));
  const bugs = parseEntries(readOr(join(root, '.planning', 'BUGS.md')), { bugs: true }).map((e) => ({ ...e, file: 'BUGS.md' }));
  // A reply that names no item (the person picking a size) carries on with the item this session is on,
  // a backlog item or a bug. A prompt is matched by name against the backlog only, as before.
  const target = findTarget(event.prompt, backlog) ?? sessionItem(notePath(event.session_id, root), [...backlog, ...bugs]);
  if (!target) return 0;
  process.stdout.write(startBuild(root, event.session_id, target) + '\n');
  return 0;
}

try {
  process.exit(main());
} catch {
  process.exit(0);
}
