#!/usr/bin/env node
// `/sig:build <words>` runs this first. It finds the open `.planning/BACKLOG.md` entry, or open
// `.planning/BUGS.md` bug, the words mean (`matchItem`), prints the open problems beside it and how to size it, and leaves the note
// `check-limits-filed.js` reads at the end, keyed by this session (CLAUDE_CODE_SESSION_ID).
//
// When nothing matches it says so, with the closest entries if any, so the agent can file the item
// and run this again. Exit code is 0 for a build; what to do next is in the output.
//
// `--split <title>` is the other use, right after a size with a `Slices:` line is picked: it says how to
// file the slices, then checks that every check of that size is in one (`splitState`). It only reads:
// nothing is crossed off and no note is left. Exit code 1 until the split is right.

import { join } from 'node:path';

import { crossOff, report } from '../tools/lib/confirm-built.js';
import { matchItem, parseEntries, splitObjections, splitState } from '../tools/lib/open-items.js';
import { findRecordsRoot, markBuildSession, readOr, recordsText, startBuild } from './records-root.js';

const splitting = process.argv[2] === '--split';
const request = process.argv.slice(splitting ? 3 : 2).join(' ').trim();
// Before anything can stop this session to ask the person: it is about this item, not an old plan.
if (!splitting && process.env.CLAUDE_CODE_SESSION_ID) markBuildSession(process.env.CLAUDE_CODE_SESSION_ID);
const root = findRecordsRoot(process.cwd());
if (!root) {
  process.stdout.write('Signal: no .planning/BACKLOG.md in this project (or not in a git repository). Create one with a `# Backlog` heading and at least one `## ` section, file the item under it as `### <title>`, commit, and run this again.\n');
  process.exit(0);
}
if (!request) {
  process.stdout.write('Signal: no item named. Ask the person which backlog item to build.\n');
  process.exit(0);
}
if (splitting) {
  const s = splitState(recordsText(root), request);
  const wrong = s?.split ? splitObjections(s) : '';
  const say = (text, code) => {
    process.stdout.write(`Signal: ${text}\n`);
    process.exit(code);
  };
  if (!s) say(`no item titled "${request}" in .planning/BACKLOG.md or BUGS.md. Use its full title; splitting an item does not change it.`, 1);
  if (!s.picked) say(`"${request}" has no size picked yet. Add its \`Picked:\` line, then run this again.`, 1);
  if (!s.split) say(`"${request}" has nothing to split: the size picked has no \`Slices:\` line.`, 0);
  if (!s.size) say(wrong.trim(), 1);
  if (!wrong)
    say(`"${request}" is split right: all ${s.total} checks of "${s.size}" are in a slice. Later slices: ${s.later.map((t) => `"${t}"`).join(', ') || 'none'}. Commit it. When this item is built, build only slice 1.`, 0);
  say(
    (s.later.length ? `the split of "${request}" is not right yet. ${wrong}` : `"${request}" is to be split, and no later slice is filed yet.\n${s.unread.map((p) => `${p}\n`).join('')}`) +
      'How to file the slices:\n' +
      '- This item becomes slice 1. Keep its title and `Sizes:` as they are, add ` · slice 1 of <how many>` to the end of its heading, and under `Picked:` put only slice 1\'s `Files:` and `Checks:`.\n' +
      `- File each later slice right after this item, in order, as its own open item: a title saying what it adds, a line \`Slice of: ${request}\`, the outcome in a sentence or two, and its \`Checks:\` as bullets. It gets no \`Picked:\` or \`Files:\`: it is sized with the person when they reach it.\n` +
      '- Copy every check of the picked size, word for word, into the slice whose work must pass it.\n' +
      'Then run this again. When it passes, commit. When this item is built, build only slice 1.',
    1,
  );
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
