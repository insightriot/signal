#!/usr/bin/env node
// `/sig:build <words>` runs this first. It finds the open `.planning/BACKLOG.md` entry the words
// mean (`matchItem`), prints the open problems beside it and how to size it, and leaves the note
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
const entries = parseEntries(readOr(join(root, '.planning', 'BACKLOG.md')));
const { target, candidates } = matchItem(request, entries);
// A finished item (built and waiting for main, or crossed off) is never offered; say so rather than
// have the agent file the same work again.
const finished = target || candidates.length ? null : matchItem(request, entries.map((e) => ({ ...e, built: false, done: !(e.done || e.built), crossed: e.done }))).target;
if (target) {
  process.stdout.write(startBuild(root, process.env.CLAUDE_CODE_SESSION_ID, target) + '\n');
} else if (finished) {
  process.stdout.write(
    (finished.crossed
      ? `Signal: "${finished.title}" is done: it is crossed off (BACKLOG.md line ${finished.line}). `
      : `Signal: "${finished.title}" is already built (it has a \`Built:\` line, BACKLOG.md line ${finished.line}) and is crossed off once that work is on the main branch. `) +
      'Do not build it again. If it needs more work, file that as a new item and build that, or add a dated `Reopened:` line under it saying why.\n',
  );
} else if (candidates.length) {
  process.stdout.write(
    `Signal: "${request}" could mean more than one open backlog item:\n` +
      candidates.map((e) => `- ${e.title}  (BACKLOG.md, line ${e.line})\n`).join('') +
      'If one of these is it, run this again with its full title. If none is, file it as a new item (below) and run this again.\n',
  );
} else {
  process.stdout.write(
    `Signal: no open backlog item matches "${request}". File it in .planning/BACKLOG.md as \`### <title>\` under the \`## \` section it belongs to, ` +
      'with a short description of what is wanted and why, commit, and run this again with that title.\n',
  );
}
