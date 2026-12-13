#!/usr/bin/env node
// PreCompact hook: before Claude Code replaces a long conversation with a summary, say what the summary
// must keep. Claude Code takes this output as instructions for the summary (measured 2026-12-13 on
// 2.1.346: a line asked for here was in it, and so was what the person had said not to do).
//
// It asks for the fields `/sig:checkpoint` saves, and gives the facts from git. It saves nothing: only
// the model has read the conversation, and git can be asked again afterwards. It runs in a project
// that has a `.planning/` folder, and prints nothing for anything it cannot read.

import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { factLines, FIELDS, gitFacts, repoRoot } from '../tools/lib/checkpoint.js';
import { printable } from '../tools/lib/printable-text.js';

try {
  let event = {};
  try {
    event = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    // No event: use the folder the hook runs in.
  }
  const cwd = typeof event?.cwd === 'string' && isAbsolute(event.cwd) ? event.cwd : process.cwd();
  const root = repoRoot(cwd);
  if (root && (existsSync(join(root, '.planning')) || existsSync(join(cwd, '.planning'))))
    process.stdout.write(
      `In the summary, give each of these its own heading, and write "none" rather than leave one out: ${FIELDS.join(', ')}.\n` +
        '- Approved: only what the person said yes to, in their words.\n' +
        '- Not approved: what they refused, limited or have not answered yet, in their words.\n' +
        '- Untested: what was built or changed and not run.\n' +
        `The facts from git at this moment, to copy as they are:\n${factLines(gitFacts(root)).map((l) => `- ${printable(l)}\n`).join('')}`,
    );
} catch {
  // A broken hook must not stop the summary.
}
