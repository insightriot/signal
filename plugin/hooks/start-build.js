#!/usr/bin/env node
// `/sig:build <words>` runs this first. It finds the open `.planning/BACKLOG.md` entry, or open
// `.planning/BUGS.md` bug, the words mean (`matchItem`), prints the open problems beside it and how to size it, and leaves the note
// `check-limits-filed.js` reads at the end, keyed by this session (CLAUDE_CODE_SESSION_ID).
//
// When nothing matches it says so, with the closest entries if any, so the agent can file the item
// and run this again. Exit code is always 0; what to do next is in the output.

import { join } from 'node:path';

import { crossOff, report } from '../tools/lib/confirm-built.js';
import { matchItem, parseEntries } from '../tools/lib/open-items.js';
import { findRecordsRoot, readOr, startBuild } from './records-root.js';

const request = process.argv.slice(2).join(' ').trim();
const root = findRecordsRoot(process.cwd());
if (!root) {
  process.stdout.write('Signal: no .planning/BACKLOG.md in this project (or not in a git repository). Create one with a `# Backlog` heading and at least one `## ` section, file the item under it as `### <title>`, commit, and run this again.\n');
  process.exit(0);
}
if (!request) {
  process.stdout.write('Signal: no item named. Ask the person which backlog item to build.\n');
  process.exit(0);
}
// Cross off what is now on the main branch first, so the note the end-of-build check reads starts
// after that commit. A sprint does this once itself and sets SIGNAL_SPRINT, so its sessions don't.
if (!process.env.SIGNAL_SPRINT) process.stdout.write(report(crossOff(root)));
// Bugs are built the same way: a classic BUGS.md gives each bug its own `## ` heading (`parseEntries` with `bugs`).
const entries = [
  ...parseEntries(readOr(join(root, '.planning', 'BACKLOG.md'))).map((e) => ({ ...e, file: 'BACKLOG.md' })),
  ...parseEntries(readOr(join(root, '.planning', 'BUGS.md')), { bugs: true }).map((e) => ({ ...e, file: 'BUGS.md' })),
];
const { target, candidates } = matchItem(request, entries);
// A finished item (built and waiting for main, or crossed off) is never offered; say so rather than
// have the agent file the same work again.
const finished = target || candidates.length ? null : matchItem(request, entries.map((e) => ({ ...e, built: false, done: !(e.done || e.built), crossed: e.done }))).target;
if (target) {
  process.stdout.write(startBuild(root, process.env.CLAUDE_CODE_SESSION_ID, target) + '\n');
} else if (finished) {
  process.stdout.write(
    (finished.crossed
      ? `Signal: "${finished.title}" is done: it is ${finished.status && finished.file === 'BUGS.md' ? 'marked fixed or closed' : 'crossed off'} (${finished.file} line ${finished.line}). `
      : `Signal: "${finished.title}" is already built (it has a \`Built:\` line, ${finished.file} line ${finished.line}) and is crossed off once that work is on the main branch. `) +
      'Do not build it again. If it needs more work, file that as a new item and build that, or add a dated `Reopened:` line under it saying why' +
      (finished.crossed && finished.status && finished.file === 'BUGS.md' ? ', and set its `**Status:**` line back to open (such as `confirmed`).\n' : '.\n'),
  );
} else if (candidates.length) {
  process.stdout.write(
    `Signal: "${request}" could mean more than one open item:\n` +
      candidates.map((e) => `- ${e.title}  (${e.file}, line ${e.line})\n`).join('') +
      (new Set(candidates.map((e) => e.title.toLowerCase())).size === 1
        ? 'They have the same title, so no words can tell them apart: ask the person which one, and reword the title of the other so the two differ, commit, and run this again.\n'
        : 'If one of these is it, run this again with its full title. If none is, file it as a new item (below) and run this again.\n'),
  );
} else {
  process.stdout.write(
    `Signal: no open backlog item or bug matches "${request}". File it in .planning/BACKLOG.md as \`### <title>\` under the \`## \` section it belongs to ` +
      '(a bug goes in .planning/BUGS.md, the way that file already holds its bugs), with a short description of what is wanted and why, commit, and run this again with that title.\n',
  );
}
