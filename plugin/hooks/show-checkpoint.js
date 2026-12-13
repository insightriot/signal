#!/usr/bin/env node
// SessionStart hook: show the checkpoint `/sig:checkpoint` saved, with what has happened to its branch
// since. Claude Code adds this output to the session's context. It runs for every kind of start,
// after a summary (`compact`) too, where the checkpoint says more than the summary may have kept.
//
// It never asks the network: "merged" is judged by the main branch as last fetched (/sig:resume
// fetches first). A sprint's sessions are not shown it: each is there for one item. Anything it
// cannot read prints nothing.

import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import { repoRoot, showText } from '../tools/lib/checkpoint.js';

try {
  if (!process.env.SIGNAL_SPRINT) {
    let event = {};
    try {
      event = JSON.parse(readFileSync(0, 'utf8'));
    } catch {
      // No event: use the folder the hook runs in.
    }
    const root = repoRoot(typeof event?.cwd === 'string' && isAbsolute(event.cwd) ? event.cwd : process.cwd());
    const text = root && showText(root);
    if (text) process.stdout.write(text + '\n');
  }
} catch {
  // A broken hook must not stop a session from starting.
}
