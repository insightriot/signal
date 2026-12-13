#!/usr/bin/env node
// A stand-in for the `claude` CLI in tests/sprint.test.js, so no test starts a real session.
// Each call (other than --version) takes the next action from SPRINT_FAKE ("build,broken,…"),
// does it in the project like a session would (`build`: code, a `Built:` line, committed), and prints a result in Claude Code's JSON shape.
// Every call's arguments and environment flags are appended to $SPRINT_FAKE_DIR/calls.jsonl.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { findRecordsRoot, notePath } from '../../../plugin/hooks/records-root.js';

const argv = process.argv.slice(2);
if (argv[0] === '--version') {
  console.log('9.9.9 (fake)');
  process.exit(0);
}
const dir = process.env.SPRINT_FAKE_DIR;
const calls = existsSync(join(dir, 'calls.jsonl')) ? readFileSync(join(dir, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).length : 0;
const env = Object.keys(process.env).filter((k) => k.startsWith('VITEST') || k === 'CLAUDE_CODE_SESSION_ID' || k === 'CLAUDECODE');
appendFileSync(join(dir, 'calls.jsonl'), JSON.stringify({ argv, env, sprint: process.env.SIGNAL_SPRINT ?? null }) + '\n');
const action = (process.env.SPRINT_FAKE ?? '').split(',')[calls] ?? 'build';

const git = (...a) => spawnSync('git', a, { encoding: 'utf8' });
const prompt = argv[argv.indexOf('-p') + 1] ?? '';
const title = prompt.startsWith('/sig:build ') ? prompt.slice('/sig:build '.length) : null;
const slug = (title ?? 'x').toLowerCase().replace(/[^a-z0-9]+/g, '-');
// The item's file: a bug is in BUGS.md, under `### ` or (the classic shape) its own `## ` heading.
const backlog = '.planning/BACKLOG.md';
const bugs = '.planning/BUGS.md';
const headings = [`### ${title}`, `## ${title}`];
const inBugs = existsSync(bugs) && readFileSync(bugs, 'utf8').split('\n').some((l) => headings.includes(l));
const records = inBugs ? bugs : backlog;

// As /sig:build says: a `Built:` line under the item, the heading left open. `strike` also crosses
// it off, as a session that does not follow the page would.
function markBuilt(strike = false) {
  const lines = readFileSync(records, 'utf8').split('\n');
  const at = lines.findIndex((l) => headings.includes(l));
  if (strike) lines[at] = `### ~~${title}~~ · **DONE — ${new Date().toISOString().slice(0, 10)}**`;
  let end = lines.findIndex((l, i) => i > at && /^#{2,3} /.test(l));
  if (end < 0) end = lines.length;
  while (end > at + 1 && /^(---)?$/.test(lines[end - 1].trim())) end--;
  lines.splice(end, 0, 'Built: it, because it was asked for.');
  writeFileSync(records, lines.join('\n'));
}
function build(strike = false) {
  mkdirSync('src', { recursive: true });
  writeFileSync(join('src', `${slug}.txt`), 'built\n');
  markBuilt(strike);
}
const commit = (msg) => {
  git('add', '-A');
  git('commit', '-q', '-m', msg);
};

let message = 'Built it.';
if (action === 'build') (build(), commit(`Build ${title}`));
else if (action === 'testrun') {
  // As a session in a project at EXECUTE: Signal's commit hook refuses the commit until the tests
  // have run, and running them leaves .planning/TEST-RUN.json untracked (the hook says not to commit it).
  build();
  const plugin = join(import.meta.dirname, '..', '..', '..', 'plugin');
  const hook = () =>
    spawnSync(process.execPath, [join(plugin, 'hooks', 'check-commit-test-run.js')], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' }, cwd: process.cwd() }),
      encoding: 'utf8',
    }).status;
  const before = hook();
  spawnSync(process.execPath, [join(plugin, 'tools', 'lib', 'test-run.js'), '--command', 'true']);
  const after = hook();
  git('add', '--', 'src', records);
  git('commit', '-q', '-m', `Build ${title}`);
  appendFileSync(join(dir, 'hook.jsonl'), JSON.stringify({ before, after }) + '\n');
}
else if (action === 'both') {
  // Builds its item and Beta with it, as the before-build text allows.
  build();
  writeFileSync(backlog, readFileSync(backlog, 'utf8').replace('### Beta\n', '### Beta\nBuilt: with Alpha.\n'));
  commit(`Build ${title} and Beta`);
} else if (action === 'reword') {
  build();
  writeFileSync(backlog, readFileSync(backlog, 'utf8').replace('### Beta\n', '### Beta, reworded\n'));
  commit(`Build ${title}`);
}
else if (action === 'strike') (build(true), commit(`Build ${title}`));
else if (action === 'broken') (build(), writeFileSync('broken', 'x\n'), commit(`Build ${title} (broken)`), (message = 'Built it. It touches `broken` too.'));
else if (action === 'dirty') {
  build();
  commit(`Build ${title}`);
  writeFileSync('leftover.txt', 'x\n');
  // An unstaged edit to a tracked file: `git status --porcelain` starts its line with a space.
  message = 'Built it, and wrote `leftover.txt`.';
  if (process.env.SPRINT_FAKE_EDIT) (writeFileSync(process.env.SPRINT_FAKE_EDIT, 'edited\n'), (message += ` Also edited \`${process.env.SPRINT_FAKE_EDIT}\`.`));
}
else if (action === 'nodone') (mkdirSync('src', { recursive: true }), writeFileSync(join('src', `${slug}.txt`), 'x\n'), commit('code only'));
else if (action === 'limit') (build(), commit(`Build ${title}`), (message = 'Built it.\n\nKnown limits: unicode input is not handled yet.'));
else if (action === 'filelimit') {
  writeFileSync(backlog, readFileSync(backlog, 'utf8') + '\n### Unicode input follow-up\nUnicode input is not handled yet.\n');
  commit('File the follow-up');
  message = 'Filed it as its own item.';
} else if (action === 'hooked') {
  // As if the session's own Stop hook had checked: it removes the note the sprint left for it.
  build();
  commit(`Build ${title}`);
  rmSync(notePath(argv[argv.indexOf('--session-id') + 1], findRecordsRoot(process.cwd())), { force: true });
  message = 'Built it.\n\nKnown limits: unicode input is not handled yet.';
} else if (action === 'wander') {
  // Ignores the instruction to stay on the sprint branch.
  git('switch', '-q', '-c', 'elsewhere');
  build();
  commit(`Build ${title} elsewhere`);
} else if (action === 'denied') {
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Could not run the tests.', session_id: `s-${calls}`, total_cost_usd: 0.1, duration_ms: 1000, permission_denials: [{ tool_name: 'Bash' }, { tool_name: 'Bash' }] }));
  process.exit(0);
} else if (action === 'vanish') {
  // Leaves for main and deletes the sprint branch, so the runner cannot go back to it.
  const sprintBranch = git('branch', '--show-current').stdout.trim();
  git('switch', '-q', 'main');
  git('branch', '-q', '-D', sprintBranch);
} else if (action === 'rewind') {
  // Drops the previous item's commit, then does its own work on top.
  git('reset', '-q', '--hard', 'HEAD~1');
  build();
  commit(`Build ${title}`);
} else if (action === 'repeat') {
  message = 'Known limits: unicode input is not handled yet.';
} else if (action === 'error') {
  console.log(JSON.stringify({ type: 'result', is_error: true, subtype: 'error_during_execution', session_id: 's-err', total_cost_usd: 0.01, duration_ms: 1000 }));
  process.exit(1);
} else if (action === 'hang') {
  spawnSync('sleep', ['30']);
}
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: message, session_id: `s-${calls}`, total_cost_usd: 0.5, duration_ms: 120000 }));
