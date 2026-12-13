// `/sig:build` builds a bug from `.planning/BUGS.md` as it builds a backlog item, and a built bug is
// crossed off only once its `Built:` line is in BUGS.md on the main branch. BUGS.md comes in two
// shapes: sections with `### ` bugs, like BACKLOG.md, and the classic one, where each bug is its own
// `## ` heading with a `**Status:**` line (often under a summary table). A classic bug is finished when
// its Status says fixed or dismissed, and is crossed off by rewriting that line. These tests use a real
// bare remote, and merge each way GitHub can.
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { appendWords, duplicatesOf } from '../plugin/tools/lib/backlog-add.js';
import { confirmable, crossOff, report, strike } from '../plugin/tools/lib/confirm-built.js';
import { gitEnv } from '../plugin/tools/lib/git-env.js';
import { BUGS_MARK, checkFiled, findRecord, flatBugs, matchItem, parseEntries, recordEntries, relevantItems, renderBeforeBuild } from '../plugin/tools/lib/open-items.js';

const ROOT = join(import.meta.dirname, '..');
const HOOKS = join(ROOT, 'plugin', 'hooks');

const BACKLOG = `# Backlog

## Reports

### Export reports as CSV files
Users want CSV, in \`src/csv.js\`.

### Print a report header line
A header on every report.
`;

// The classic shape, as a real project keeps it: a summary table, then each bug its own `## ` heading.
const CLASSIC = `# Bugs

| ID | Status | What |
|---|---|---|
| B1 | \`fixed\` | Snapshot load |

## Snapshot load uses strict validation

**Status:** fixed in PR #160: the snapshot read checks in two tiers.

Details.

---

## Sidebar times do not update until the list re-renders

**Status:** needs-triage · P3 (found 2026-10-12)

The "Xm ago" times in \`src/sidebar.js\` stay put.

### Steps

Open the list and wait a minute.

---

## Old crash on empty export was not a bug

**Status:** \`dismissed\`: it was the browser.

---
`;

const SECTIONED = `# Bugs

## Reports

### CSV export drops the last row
Seen in \`src/csv.js\`.
`;

const BUG = 'Sidebar times do not update until the list re-renders';
const BUILT = '\nBuilt: the sidebar times tick every minute, with a test in `tests/sidebar.test.js`.\n';
const withBuilt = (md = CLASSIC) => md.replace('stay put.\n', `stay put.\n${BUILT}`);

describe('reading a classic BUGS.md', () => {
  const e = parseEntries(CLASSIC, { bugs: true });
  const by = (t) => e.find((x) => x.title === t);
  it('reads each `## ` heading as a bug, and its `### Steps` as part of it, not a bug of its own', () => {
    expect(flatBugs(CLASSIC)).toBe(false);
    expect(e.filter((x) => x.item).map((x) => x.title)).toEqual(['Snapshot load uses strict validation', BUG, 'Old crash on empty export was not a bug']);
    expect(by('Steps').item).toBe(false);
    expect(by(BUG).section).toBeNull();
  });
  it('a bug whose Status says fixed or dismissed is finished; needs-triage is open', () => {
    expect(by('Snapshot load uses strict validation').done).toBe(true);
    expect(by('Old crash on empty export was not a bug').done).toBe(true);
    expect(by(BUG).done).toBe(false);
  });
  it('a Built: line under the Status line, or under its Steps, makes the bug built', () => {
    expect(parseEntries(withBuilt(), { bugs: true }).find((x) => x.title === BUG)).toMatchObject({ built: true, done: false });
    const under = CLASSIC.replace('wait a minute.\n', `wait a minute.\n${BUILT}`);
    expect(parseEntries(under, { bugs: true }).find((x) => x.title === BUG).built).toBe(true);
  });
  it('a flat file with no Status lines is still read as bugs', () => {
    const md = '# Bugs\n\n## Export button does nothing on Safari\n\nClick it.\n';
    expect(parseEntries(md, { bugs: true })[0]).toMatchObject({ item: true, done: false });
  });
  it('in a sectioned BUGS.md the `## ` headings stay sections and the `### ` bugs are items', () => {
    const s = parseEntries(SECTIONED, { bugs: true });
    expect(s.map((x) => [x.title, x.item])).toEqual([
      ['Reports', false],
      ['CSV export drops the last row', true],
    ]);
  });
  it('BACKLOG.md is not read as bugs: a `## ` section with text is still a section', () => {
    expect(parseEntries('## Reports\n\n**Status:** fixed\n\n### Export reports as CSV files\nx\n')[0]).toMatchObject({ item: false, done: false });
  });
});

describe('the records text the end-of-build check keeps', () => {
  const text = BACKLOG + BUGS_MARK + CLASSIC;
  it('reads BUGS.md as bugs, with its own line numbers', () => {
    const bug = findRecord(text, BUG, 'BUGS.md');
    expect(bug).toMatchObject({ file: 'BUGS.md', item: true, line: CLASSIC.split('\n').indexOf(`## ${BUG}`) + 1 });
    expect(findRecord(text, 'Export reports as CSV files')).toMatchObject({ file: 'BACKLOG.md' });
  });
  it('finds the item in the file the note names when a bug and a backlog item share a title', () => {
    const both = BACKLOG.replace('### Print a report header line', `### ${BUG}`) + BUGS_MARK + CLASSIC;
    expect(findRecord(both, BUG, 'BUGS.md').file).toBe('BUGS.md');
    expect(findRecord(both, BUG, 'BACKLOG.md').file).toBe('BACKLOG.md');
  });
  it('a note from before this change (no mark) is read as it was', () => {
    expect(recordEntries(`${BACKLOG}\n${CLASSIC}`).every((e) => e.file === 'BACKLOG.md')).toBe(true);
  });
  it('limits written inside a built bug are buried, not kept', () => {
    const after = BACKLOG + BUGS_MARK + withBuilt().replace(BUILT, `${BUILT}Known limit: the times do not update while the tab is hidden.\n`);
    const r = checkFiled({ message: 'Known limits:\n- the times do not update while the tab is hidden', before: text, after, targetTitle: BUG, targetFile: 'BUGS.md' });
    expect(r).toMatchObject({ ok: false, buried: true });
  });
});

describe('before building a bug', () => {
  it('says a classic bug has no section, shows open bugs naming its files, and names BUGS.md', () => {
    const bugs = parseEntries(CLASSIC + '\n## Sidebar flickers on resize\n\n**Status:** confirmed\n\nIn `src/sidebar.js`.\n', { bugs: true }).map((e) => ({ ...e, file: 'BUGS.md' }));
    const target = bugs.find((e) => e.title === BUG);
    const items = relevantItems(target, bugs, bugs);
    expect(items.bugs.map((e) => e.title)).toEqual(['Sidebar flickers on resize']);
    const text = renderBeforeBuild(target, items);
    expect(text).toMatch(/is a bug with its own heading in BUGS\.md, so it has no section/);
    expect(text).toMatch(/Open bugs that name a file this bug names:/);
    expect(text).toMatch(/in its item in \.planning\/BUGS\.md/);
    expect(text).not.toMatch(/same backlog section/);
  });
  it('never lists the item being built beside itself', () => {
    const e = parseEntries(BACKLOG);
    const again = parseEntries(BACKLOG).find((x) => x.title === 'Export reports as CSV files');
    expect(relevantItems(again, e).open.map((x) => x.title)).toEqual(['Print a report header line']);
  });
  it('/sig:build is not offered a finished classic bug', () => {
    const e = parseEntries(CLASSIC, { bugs: true });
    expect(matchItem('Snapshot load uses strict validation', e).target).toBeNull();
    expect(matchItem(BUG, e).target?.title).toBe(BUG);
    expect(matchItem(BUG, parseEntries(withBuilt(), { bugs: true })).target).toBeNull();
  });
});

describe('crossing off a bug', () => {
  it('rewrites the Status line of a classic bug, keeping what it said, and strikes the heading of a `### ` bug', () => {
    const md = withBuilt();
    const { ready } = confirmable(md, md, { bugs: true });
    expect(ready.map((e) => e.title)).toEqual([BUG]);
    const out = strike(md, ready, () => '2026-12-12', 'origin/main');
    expect(out).toContain('**Status:** fixed 2026-12-12: built, and on origin/main (was: needs-triage · P3 (found 2026-10-12))\n');
    expect(out).toContain(`## ${BUG}\n`);
    expect(parseEntries(out, { bugs: true }).find((e) => e.title === BUG).done).toBe(true);
    const sec = SECTIONED.replace('`src/csv.js`.\n', '`src/csv.js`.\nBuilt: keeps the last row.\n');
    const s = confirmable(sec, sec, { bugs: true }).ready;
    expect(strike(sec, s, () => '2026-12-12')).toContain('### ~~CSV export drops the last row~~ · **DONE — 2026-12-12**');
  });
});

let tmp;
let remote;
let dir;
const run = (cwd, ...a) => {
  const r = spawnSync('git', a, { cwd, env: gitEnv(cwd), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const git = (...a) => run(dir, ...a);
const file = (name) => join(dir, '.planning', name);
const bugs = () => readFileSync(file('BUGS.md'), 'utf8');
const backlog = () => readFileSync(file('BACKLOG.md'), 'utf8');
const commitAll = (msg) => {
  git('add', '-A');
  git('commit', '-q', '-m', msg);
};
const setup = (cwd) => {
  run(cwd, 'config', 'user.email', 't@example.com');
  run(cwd, 'config', 'user.name', 'T');
  run(cwd, 'config', 'commit.gpgsign', 'false');
};
/** Fix the sidebar bug on a branch: code and a `Built:` line, the Status left as it was. */
const fixOnBranch = (branch = 'fix') => {
  git('switch', '-q', '-c', branch);
  writeFileSync(join(dir, 'sidebar.js'), 'export const tick = 60;\n');
  writeFileSync(file('BUGS.md'), withBuilt(bugs()));
  commitAll('Sidebar times tick');
};
const mergeOnRemote = (how, branch = 'fix') => {
  git('push', '-q', 'origin', branch);
  const other = join(tmp, `merger-${how}-${branch}`);
  run(tmp, 'clone', '-q', remote, other);
  setup(other);
  run(other, 'fetch', '-q', 'origin', branch);
  if (how === 'merge') run(other, 'merge', '-q', '--no-ff', '-m', 'Merge', `origin/${branch}`);
  if (how === 'squash') {
    run(other, 'merge', '-q', '--squash', `origin/${branch}`);
    run(other, 'commit', '-q', '-m', 'Squashed');
  }
  if (how === 'rebase') {
    run(other, 'switch', '-q', '-c', 'tmp', `origin/${branch}`);
    run(other, 'rebase', '-q', 'main');
    run(other, 'switch', '-q', 'main');
    run(other, 'merge', '-q', '--ff-only', 'tmp');
  }
  run(other, 'push', '-q', 'origin', 'main');
};
const fixedLine = (date) => `**Status:** fixed ${date}: built, and on origin/main (was: needs-triage · P3 (found 2026-10-12))`;
const bugNow = () => parseEntries(bugs(), { bugs: true }).find((e) => e.title === BUG);

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'sig-build-bugs-'));
  remote = join(tmp, 'remote.git');
  run(tmp, 'init', '-q', '--bare', '-b', 'main', remote);
  dir = join(tmp, 'work');
  run(tmp, 'clone', '-q', remote, dir);
  setup(dir);
  git('switch', '-q', '-c', 'main');
  mkdirSync(join(dir, '.planning'));
  writeFileSync(file('BACKLOG.md'), BACKLOG);
  writeFileSync(file('BUGS.md'), CLASSIC);
  commitAll('Records');
  git('push', '-q', '-u', 'origin', 'main');
  git('remote', 'set-head', 'origin', 'main');
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('crossOff against a real remote, for bugs', () => {
  for (const how of ['merge', 'squash', 'rebase']) {
    it(`marks a classic bug fixed once its Built: line is on main (${how}), committing only BUGS.md`, () => {
      fixOnBranch();
      mergeOnRemote(how);
      const date = git('log', '-1', '--format=%cs', 'origin/main');
      const r = crossOff(dir);
      expect(r).toMatchObject({ crossed: [`${BUG} (BUGS.md)`], waiting: [], committed: true, problem: null });
      expect(bugs()).toContain(fixedLine(date));
      expect(bugNow()).toMatchObject({ done: true, built: false });
      expect(git('show', '--name-only', '--format=%s', 'HEAD')).toBe(`Bugs: cross off "${BUG}", built and on origin/main\n\n.planning/BUGS.md`);
      expect(report(r)).toMatch(/crossed off 1 item whose work is on origin\/main:\n- Sidebar times do not update until the list re-renders \(BUGS\.md\)/);
    });
  }

  it('a fixed bug that was never merged stays open and is listed as waiting', () => {
    fixOnBranch();
    git('push', '-q', 'origin', 'fix');
    const r = crossOff(dir);
    expect(r).toMatchObject({ crossed: [], waiting: [`${BUG} (BUGS.md)`], committed: false });
    expect(bugNow()).toMatchObject({ built: true, done: false });
  });

  it('two branches marking the same bug fixed write the same line, so they merge cleanly', () => {
    fixOnBranch();
    mergeOnRemote('squash');
    git('switch', '-q', '-c', 'other', 'fix');
    expect(crossOff(dir).committed).toBe(true);
    git('switch', '-q', 'fix');
    expect(crossOff(dir).committed).toBe(true);
    git('merge', '-q', '--no-edit', 'other');
    expect(bugs().match(/\*\*Status:\*\* fixed \d{4}-\d{2}-\d{2}: built/g)).toHaveLength(1);
  });

  it('uncommitted edits to BUGS.md leave it alone, and a backlog item on main is still crossed off', () => {
    git('switch', '-q', '-c', 'fix');
    writeFileSync(file('BUGS.md'), withBuilt(bugs()));
    writeFileSync(file('BACKLOG.md'), backlog().replace('`src/csv.js`.\n', '`src/csv.js`.\n\nBuilt: CSV export.\n'));
    commitAll('both');
    mergeOnRemote('merge');
    writeFileSync(file('BUGS.md'), bugs() + '\nA note being written.\n');
    const r = crossOff(dir);
    expect(r.crossed).toEqual(['Export reports as CSV files']);
    expect(r.waiting).toEqual([`${BUG} (BUGS.md)`]);
    expect(r.problem).toMatch(/\.planning\/BUGS\.md has uncommitted changes/);
    expect(bugs()).toContain('A note being written.');
    expect(bugs()).not.toContain('**Status:** fixed 2');
    expect(git('show', '--name-only', '--format=%s', 'HEAD')).toBe('Backlog: cross off "Export reports as CSV files", built and on origin/main\n\n.planning/BACKLOG.md');
  });

  it('a bug and a backlog item on main together are crossed off in one commit', () => {
    git('switch', '-q', '-c', 'fix');
    writeFileSync(file('BUGS.md'), withBuilt(bugs()));
    writeFileSync(file('BACKLOG.md'), backlog().replace('`src/csv.js`.\n', '`src/csv.js`.\n\nBuilt: CSV export.\n'));
    commitAll('both');
    mergeOnRemote('merge');
    expect(crossOff(dir)).toMatchObject({ crossed: ['Export reports as CSV files', `${BUG} (BUGS.md)`], committed: true });
    expect(git('show', '--name-only', '--format=%s', 'HEAD')).toBe('Records: cross off 2 items, built and on origin/main\n\n.planning/BACKLOG.md\n.planning/BUGS.md');
  });

  it('when main has no BUGS.md, a built bug waits and the report says why', () => {
    const other = join(tmp, 'no-bugs');
    run(tmp, 'clone', '-q', remote, other);
    setup(other);
    run(other, 'rm', '-q', '.planning/BUGS.md');
    run(other, 'commit', '-q', '-m', 'drop bugs');
    run(other, 'push', '-q', 'origin', 'main');
    fixOnBranch();
    const r = crossOff(dir);
    expect(r.waiting).toEqual([`${BUG} (BUGS.md)`]);
    expect(r.problem).toMatch(/nothing in BUGS\.md was crossed off: origin\/main has no \.planning\/BUGS\.md/);
  });

  it('a reopened bug can be built again, and its old Built: line no longer marks it fixed', () => {
    fixOnBranch();
    mergeOnRemote('merge');
    crossOff(dir);
    // The person reopens it: Status back to open, and a dated Reopened: line saying why.
    writeFileSync(file('BUGS.md'), bugs().replace(/\*\*Status:\*\* fixed \d{4}-\d{2}-\d{2}: built.*\n/, '**Status:** confirmed\n').replace(BUILT, `${BUILT}\nReopened: 2026-12-12, still stale after sleep.\n`));
    commitAll('reopen');
    expect(bugNow()).toMatchObject({ done: false, built: false });
    expect(matchItem(BUG, parseEntries(bugs(), { bugs: true })).target?.title).toBe(BUG);
    expect(crossOff(dir).crossed).toEqual([]);
  });

  it('when the commit fails, both files are put back', () => {
    git('switch', '-q', '-c', 'fix');
    writeFileSync(file('BUGS.md'), withBuilt(bugs()));
    writeFileSync(file('BACKLOG.md'), backlog().replace('`src/csv.js`.\n', '`src/csv.js`.\n\nBuilt: CSV export.\n'));
    commitAll('both');
    mergeOnRemote('merge');
    const was = [backlog(), bugs()];
    writeFileSync(join(dir, '.git', 'index.lock'), '');
    const r = crossOff(dir);
    rmSync(join(dir, '.git', 'index.lock'));
    expect(r).toMatchObject({ crossed: [], committed: false });
    expect(r.problem).toMatch(/the commit failed/);
    expect([backlog(), bugs()]).toEqual(was);
  });
});

const start = (words, env = {}) =>
  spawnSync(process.execPath, [join(HOOKS, 'start-build.js'), ...words.split(' ')], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } }).stdout;
const stopHook = (session, message) =>
  spawnSync(process.execPath, [join(HOOKS, 'check-limits-filed.js')], {
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: session, cwd: dir, last_assistant_message: message }),
    encoding: 'utf8',
  });

describe('/sig:build on a bug', () => {
  it('finds a classic bug by its words, and shows it as a bug in BUGS.md', () => {
    const out = start('sidebar times do not update', { CLAUDE_CODE_SESSION_ID: randomUUID() });
    expect(out).toMatch(new RegExp(`before you build "${BUG}"`));
    expect(out).toMatch(/is a bug with its own heading in BUGS\.md/);
    expect(out).toMatch(/in its item in \.planning\/BUGS\.md/);
  });

  it('names the file of each candidate when the words fit a bug and a backlog item', () => {
    writeFileSync(file('BUGS.md'), CLASSIC + '\n## Export reports drop the header\n\n**Status:** confirmed\n');
    commitAll('another');
    const out = start('export reports');
    expect(out).toMatch(/could mean more than one open item:/);
    expect(out).toMatch(/- Export reports as CSV files {2}\(BACKLOG\.md, line \d+\)/);
    expect(out).toMatch(/- Export reports drop the header {2}\(BUGS\.md, line \d+\)/);
  });

  it('says a fixed bug is done, and a built one is built, rather than asking to file it', () => {
    expect(start('Snapshot load uses strict validation')).toMatch(/is done: it is marked fixed or closed \(BUGS\.md line \d+\)/);
    expect(start('Snapshot load uses strict validation')).toMatch(/add a dated `Reopened:` line under it saying why, and set its `\*\*Status:\*\*` line back to open/);
    fixOnBranch();
    expect(start(BUG)).toMatch(/is already built \(it has a `Built:` line, BUGS\.md line \d+\)/);
  });

  it('crosses off a bug that reached main before it starts the build', () => {
    fixOnBranch();
    mergeOnRemote('squash');
    const out = start('Print a report header line');
    expect(out).toMatch(/crossed off 1 item whose work is on origin\/main:\n- Sidebar times do not update until the list re-renders \(BUGS\.md\)/);
  });

  it('the end check sends the agent back when it marked the bug fixed itself, with the Status to put back', () => {
    const session = randomUUID();
    start(BUG, { CLAUDE_CODE_SESSION_ID: session });
    writeFileSync(join(dir, 'sidebar.js'), 'export const tick = 60;\n');
    writeFileSync(file('BUGS.md'), withBuilt(bugs()).replace('**Status:** needs-triage · P3 (found 2026-10-12)', '**Status:** fixed'));
    const r = stopHook(session, 'Fixed the sidebar times.');
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/you marked "Sidebar times do not update until the list re-renders" finished in its `\*\*Status:\*\*` line/);
    expect(r.stderr).toMatch(/Put the line back to `\*\*Status:\*\* needs-triage · P3 \(found 2026-10-12\)`/);
    expect(r.stderr).toMatch(/no `Files:` list and `Checks:` bullets in \.planning\/BUGS\.md/);
  });

  it('the end check passes a bug left open with its Built: line, Files and Checks, and limits filed as new bugs', () => {
    const session = randomUUID();
    start(BUG, { CLAUDE_CODE_SESSION_ID: session });
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(join(dir, 'sidebar.js'), 'export const tick = 60;\n');
    writeFileSync(join(dir, 'tests', 'sidebar.test.js'), 'test\n');
    const shaped = BUILT.replace('\nBuilt:', '\nFiles: `sidebar.js`\nChecks:\n- the times tick, in `tests/sidebar.test.js`\n\nBuilt:');
    writeFileSync(file('BUGS.md'), bugs().replace('stay put.\n', `stay put.\n${shaped}`) + '\n## Sidebar times stop while the tab is hidden\n\n**Status:** needs-triage\n\nFound while fixing the sidebar times.\n');
    const r = stopHook(session, 'Fixed the sidebar times.\n\nKnown limits:\n- the times stop while the tab is hidden');
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });
});

describe('/sig:add and a built classic bug', () => {
  it('treats it as finished: not a repeat, and words are not appended to it', () => {
    const md = withBuilt();
    expect(duplicatesOf(BUG, parseEntries(md, { bugs: true })).exact).toEqual([]);
    writeFileSync(file('BUGS.md'), md);
    commitAll('built');
    expect(appendWords(dir, { title: BUG, words: 'x', date: '2026-12-12', commit: false }).ok).toBe(false);
  });
});

describe('found by the independent review', () => {
  it('a backlog item with a Status line is crossed off by its heading, not left waiting forever', () => {
    git('switch', '-q', '-c', 'fix');
    writeFileSync(file('BACKLOG.md'), backlog().replace('`src/csv.js`.\n', '`src/csv.js`.\n**Status:** in progress\n\nBuilt: CSV export.\n'));
    commitAll('built');
    mergeOnRemote('merge');
    const r = crossOff(dir);
    expect(r).toMatchObject({ crossed: ['Export reports as CSV files'], committed: true, problem: null });
    expect(backlog()).toMatch(/^### ~~Export reports as CSV files~~ · \*\*DONE — \d{4}-\d{2}-\d{2}\*\*$/m);
    expect(backlog()).toContain('**Status:** in progress');
  });

  it('withdrawn, not-a-bug, invalid, obsolete, superseded and a bold Fixed are finished', () => {
    for (const st of ['withdrawn (duplicate)', 'not-a-bug (closed 2026-08-01)', 'invalid', 'obsolete', 'superseded by B9', '**Fixed**', '✓ fixed']) {
      const e = parseEntries(`# Bugs\n\n## Some bug that was reported\n\n**Status:** ${st}\n`, { bugs: true })[0];
      expect([st, e.done]).toEqual([st, true]);
    }
    expect(parseEntries('# Bugs\n\n## Some bug that was reported\n\n**Status:** not fixed yet\n', { bugs: true })[0].done).toBe(false);
  });

  it('a short exact title is that item even when a bug shares its words', () => {
    const e = [
      ...parseEntries('# Backlog\n\n## UI\n\n### Dark mode\nx\n').map((x) => ({ ...x, file: 'BACKLOG.md' })),
      ...parseEntries('# Bugs\n\n## Dark mode flickers\n\n**Status:** confirmed\n', { bugs: true }).map((x) => ({ ...x, file: 'BUGS.md' })),
    ];
    expect(matchItem('Dark mode', e).target).toMatchObject({ title: 'Dark mode', file: 'BACKLOG.md' });
    expect(matchItem('Dark mode flickers', e).target).toMatchObject({ file: 'BUGS.md' });
  });

  it('two items with the same title are not guessed, and the person is asked to reword one', () => {
    writeFileSync(file('BUGS.md'), CLASSIC + '\n## Export reports as CSV files\n\n**Status:** confirmed\n');
    commitAll('twin');
    const out = start('Export reports as CSV files');
    expect(out).toMatch(/could mean more than one open item/);
    expect(out).toMatch(/They have the same title, so no words can tell them apart/);
  });

  it('a reply in a bug build carries on with that bug, as it does with a backlog item', () => {
    const session = randomUUID();
    start(BUG, { CLAUDE_CODE_SESSION_ID: session });
    const r = spawnSync(process.execPath, [join(HOOKS, 'show-open-items.js')], {
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, cwd: dir, prompt: 'Go with the first size.' }),
      encoding: 'utf8',
    });
    expect(r.stdout).toMatch(new RegExp(`before you build "${BUG}"`));
  });

  it('in a flat BUGS.md, a `## ` summary table is not a bug', () => {
    const md = '# Bugs\n\n## Summary\n\n| ID | File |\n|---|---|\n| B1 | `src/a.js` |\n\n## Export button does nothing on Safari\n\nIn `src/a.js`.\n';
    expect(parseEntries(md, { bugs: true }).map((e) => [e.title, e.item])).toEqual([
      ['Summary', false],
      ['Export button does nothing on Safari', true],
    ]);
  });

  it('a backlog item under no section is not called a bug', () => {
    const e = parseEntries('# Backlog\n\n### Add CSV export to reports\nx\n').map((x) => ({ ...x, file: 'BACKLOG.md' }));
    const text = renderBeforeBuild(e[0], relevantItems(e[0], e, []));
    expect(text).toMatch(/is under no `## ` section/);
    expect(text).not.toMatch(/is a bug/);
  });

  it('/sig:add refuses a backlog title that an open bug already has', async () => {
    const { addEntry } = await import('../plugin/tools/lib/backlog-add.js');
    const r = addEntry(dir, { title: BUG, section: 'Reports', words: 'x', date: '2026-12-12', notDuplicate: true });
    expect(r).toMatchObject({ ok: false, why: expect.stringMatching(/already open .*BUGS\.md/) });
  });
});
