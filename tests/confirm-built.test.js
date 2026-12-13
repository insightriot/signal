// An item is crossed off only once its work is on the main branch (`plugin/tools/lib/confirm-built.js`).
// `/sig:build` writes a `Built:` line and leaves the heading open; the item is struck when that same
// line is in BACKLOG.md on origin's default branch. These tests use a real bare remote, and merge
// each way GitHub can: a merge commit, a squash, a rebase.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { confirmable, crossOff, mainRef, report, strike } from '../plugin/tools/lib/confirm-built.js';
import { gitEnv } from '../plugin/tools/lib/git-env.js';
import { checkFiled, matchItem, parseEntries, relevantItems } from '../plugin/tools/lib/open-items.js';
import { addEntry, appendWords, duplicatesOf } from '../plugin/tools/lib/backlog-add.js';
import { chooseItems } from '../plugin/tools/lib/sprint.js';

const ROOT = join(import.meta.dirname, '..');
const CLI = join(ROOT, 'plugin', 'tools', 'lib', 'confirm-built.js');
const START = join(ROOT, 'plugin', 'hooks', 'start-build.js');

const BACKLOG = `# Backlog

## Reports

### Export reports as CSV files
Users want CSV.

### Print a report header line
A header on every report.
`;

const BUILT = '\nBuilt: CSV export, with a test in `tests/csv.test.js`.\n';

let tmp;
let remote;
let dir;
const run = (cwd, ...a) => {
  const r = spawnSync('git', a, { cwd, env: gitEnv(cwd), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const git = (...a) => run(dir, ...a);
const path = () => join(dir, '.planning', 'BACKLOG.md');
const backlog = () => readFileSync(path(), 'utf8');
const write = (md) => writeFileSync(path(), md);
const commitAll = (msg) => {
  git('add', '-A');
  git('commit', '-q', '-m', msg);
};
const setup = (cwd) => {
  run(cwd, 'config', 'user.email', 't@example.com');
  run(cwd, 'config', 'user.name', 'T');
  run(cwd, 'config', 'commit.gpgsign', 'false');
};
/** Build the CSV item on a branch: code, a `Built:` line, the heading left open. */
const buildOnBranch = (branch = 'feature') => {
  git('switch', '-q', '-c', branch);
  writeFileSync(join(dir, 'csv.js'), 'export const csv = 1;\n');
  write(backlog().replace('Users want CSV.\n', `Users want CSV.\n${BUILT}`));
  commitAll('CSV export');
};
/** The remote's main takes the branch: a merge commit, a squash or a rebase, made in a second clone. */
const mergeOnRemote = (how, branch = 'feature') => {
  git('push', '-q', 'origin', branch);
  const other = join(tmp, `merger-${how}`);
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

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'sig-confirm-'));
  remote = join(tmp, 'remote.git');
  run(tmp, 'init', '-q', '--bare', '-b', 'main', remote);
  dir = join(tmp, 'work');
  run(tmp, 'clone', '-q', remote, dir);
  setup(dir);
  git('switch', '-q', '-c', 'main');
  mkdirSync(join(dir, '.planning'));
  write(BACKLOG);
  commitAll('Backlog');
  git('push', '-q', '-u', 'origin', 'main');
  git('remote', 'set-head', 'origin', 'main');
});
afterEach(async () => {
  // Every test here is synchronous: let the worker answer vitest between them, or a slow run times out.
  await new Promise((r) => setImmediate(r));
  rmSync(tmp, { recursive: true, force: true });
});

describe('the built state', () => {
  const md = BACKLOG.replace('Users want CSV.\n', `Users want CSV.\n${BUILT}`);
  it('an open heading with a Built: line reads as built, not done', () => {
    const e = parseEntries(md).find((x) => x.title === 'Export reports as CSV files');
    expect(e).toMatchObject({ done: false, built: true });
    expect(parseEntries(md).find((x) => x.title === 'Print a report header line').built).toBe(false);
  });
  it('/sig:build does not offer a built item', () => {
    expect(matchItem('Export reports as CSV files', parseEntries(md)).target).toBeNull();
    expect(matchItem('Print a report header line', parseEntries(md)).target?.title).toBe('Print a report header line');
  });
  it('a sprint skips a built item, named or not', () => {
    const sized = md.replace(BUILT, `${BUILT}Picked: As asked\n`);
    expect(chooseItems(sized, []).items).toEqual([]);
    const named = chooseItems(sized, ['Export reports as CSV files']);
    expect(named.items).toEqual([]);
    expect(named.skipped[0]).toMatch(/already built/);
  });
  it('before a build, a built item beside it is shown as a done one', () => {
    const entries = parseEntries(md);
    const target = entries.find((e) => e.title === 'Print a report header line');
    const r = relevantItems(target, entries);
    expect(r.open).toEqual([]);
    expect(r.done.map((e) => e.title)).toEqual(['Export reports as CSV files']);
  });
  it('/sig:add treats a built item as finished: a new one with its title is filed, words are not appended to it', () => {
    expect(duplicatesOf('Export reports as CSV files', parseEntries(md)).exact).toEqual([]);
    write(md);
    commitAll('built');
    const r = addEntry(dir, { title: 'Export reports as CSV files', section: 'Reports', words: 'Again, with totals.', date: '2026-12-11' });
    expect(r.ok).toBe(true);
    expect(appendWords(dir, { title: 'Print a report header line', words: 'x', date: '2026-12-11', commit: false }).ok).toBe(true);
  });
  it('limits written inside the item as it is built are buried, not kept open', () => {
    const before = BACKLOG;
    const after = BACKLOG.replace('Users want CSV.\n', 'Users want CSV.\n\nBuilt: CSV export. Known limits: no totals row yet.\n');
    const r = checkFiled({ message: 'Done.\n\nKnown limits: no totals row yet.', before, after, targetTitle: 'Export reports as CSV files' });
    expect(r.ok).toBe(false);
    expect(r.buried).toBe(true);
  });
  it('limits written into an open item that was not built still count as kept', () => {
    const after = BACKLOG.replace('Users want CSV.\n', 'Users want CSV.\n\nStopped: not yet tested on large files.\n');
    expect(checkFiled({ message: 'Stopped. Not yet tested on large files.', before: BACKLOG, after, targetTitle: 'Export reports as CSV files' }).ok).toBe(true);
  });
});

describe('confirmable and strike', () => {
  const local = BACKLOG.replace('Users want CSV.\n', `Users want CSV.\n${BUILT}`);
  it('needs the same Built: line on main, not only the title', () => {
    expect(confirmable(local, local).ready.map((e) => e.title)).toEqual(['Export reports as CSV files']);
    expect(confirmable(local, BACKLOG).ready).toEqual([]);
    const olderDone = `${BACKLOG}\n### ~~Export reports as CSV files~~ · **DONE — 2026-01-01**\nBuilt: an older CSV export.\n`;
    expect(confirmable(local, olderDone).ready).toEqual([]);
  });
  it('a second Built: line waits until it too is on main', () => {
    const twice = local.replace(BUILT, `${BUILT}Built: totals row.\n`);
    expect(confirmable(twice, local).ready).toEqual([]);
    expect(confirmable(twice, twice).ready).toHaveLength(1);
    expect(parseEntries('### An item with two lines\na\n**Built:** x\nBuilt: y').at(-1).builtLines).toEqual(['**Built:** x', 'Built: y']);
  });

  it('a Built: line under a subheading belongs to the item, and only the item is struck', () => {
    const md = '# Backlog\n\n## Reports\n\n### Export reports as CSV files\nUsers want CSV.\n\n#### Notes\nSome notes.\n\nBuilt: CSV export.\n';
    const entries = parseEntries(md);
    expect(entries.find((e) => e.title === 'Export reports as CSV files').built).toBe(true);
    expect(entries.find((e) => e.title === 'Notes').built).toBe(false);
    const { ready } = confirmable(md, md);
    expect(ready.map((e) => e.title)).toEqual(['Export reports as CSV files']);
    expect(strike(md, ready, () => '2026-12-10')).toContain('### ~~Export reports as CSV files~~ · **DONE — 2026-12-10**\n');
  });

  it('a Built: line in a code example does not count', () => {
    const md = '### Document the record format\nShow it:\n\n```\nBuilt: what was built\n```\n';
    expect(parseEntries(md)[0].built).toBe(false);
    expect(matchItem('Document the record format', parseEntries(md)).target).not.toBeNull();
  });

  it('a Reopened: line makes an item buildable again, and its old Built: line no longer crosses it off', () => {
    const md = local.replace(BUILT, `${BUILT}Reopened: 2026-12-11, also needs XLSX.\n`);
    const e = parseEntries(md).find((x) => x.title === 'Export reports as CSV files');
    expect(e.built).toBe(false);
    expect(matchItem('Export reports as CSV files', parseEntries(md)).target?.title).toBe('Export reports as CSV files');
    const rebuilt = md.replace('also needs XLSX.\n', 'also needs XLSX.\nBuilt: XLSX too.\n');
    expect(confirmable(rebuilt, local).ready).toEqual([]);
    expect(confirmable(rebuilt, rebuilt).ready).toHaveLength(1);
  });

  it('says when main has the item with a different Built: line', () => {
    const reworded = local.replace('`tests/csv.test.js`.', '`tests/csv.test.js` (#42).');
    expect(confirmable(local, reworded).differs.map((e) => e.title)).toEqual(['Export reports as CSV files']);
  });
  it('strikes the heading so every reader sees it done, keeping the line endings', () => {
    const e = parseEntries(local).find((x) => x.built);
    const out = strike(local.replace(/\n/g, '\r\n'), [e], () => '2026-12-10');
    expect(out).toContain('### ~~Export reports as CSV files~~ · **DONE — 2026-12-10**\r\n');
    expect(parseEntries(out).find((x) => x.title === 'Export reports as CSV files')).toMatchObject({ done: true, built: false });
  });
});

describe('crossOff against a real remote', () => {
  for (const how of ['merge', 'squash', 'rebase']) {
    it(`crosses the item off once a ${how} merge puts it on origin/main, and commits only the backlog`, () => {
      buildOnBranch();
      expect(crossOff(dir).crossed).toEqual([]);
      mergeOnRemote(how);
      git('switch', '-q', '-c', 'next', 'feature');
      writeFileSync(join(dir, 'wip.txt'), 'the person is working\n');
      const r = crossOff(dir);
      expect(r).toMatchObject({ crossed: ['Export reports as CSV files'], waiting: [], checked: 'origin/main', committed: true, problem: null });
      expect(backlog()).toMatch(/^### ~~Export reports as CSV files~~ · \*\*DONE — \d{4}-\d{2}-\d{2}\*\*$/m);
      expect(git('show', '--name-only', '--format=', 'HEAD')).toBe('.planning/BACKLOG.md');
      expect(git('status', '--porcelain')).toBe('?? wip.txt');
      expect(report(r)).toMatch(/crossed off 1 item whose work is on origin\/main/);
    });
  }

  it('leaves built work that was never pushed open, and says it is waiting', () => {
    buildOnBranch();
    const r = crossOff(dir);
    expect(r).toMatchObject({ crossed: [], waiting: ['Export reports as CSV files'] });
    expect(report(r)).toMatch(/1 item is built and waiting for the work to reach origin\/main/);
    expect(backlog()).toContain('### Export reports as CSV files\n');
  });

  it('a branch pushed but not merged stays open', () => {
    buildOnBranch();
    git('push', '-q', 'origin', 'feature');
    expect(crossOff(dir).crossed).toEqual([]);
  });

  it('strikes nothing on a branch whose own copy has no Built: line yet (behind main)', () => {
    buildOnBranch();
    mergeOnRemote('merge');
    git('switch', '-q', 'main');
    expect(crossOff(dir).crossed).toEqual([]);
    expect(backlog()).not.toContain('~~');
  });

  it('two branches crossing off the same item write the same line, so they merge cleanly', () => {
    buildOnBranch();
    mergeOnRemote('squash');
    git('switch', '-q', '-c', 'one', 'feature');
    crossOff(dir);
    const a = backlog();
    git('switch', '-q', '-c', 'two', 'feature');
    crossOff(dir, { today: '2099-01-01' });
    expect(backlog()).toBe(a);
    git('switch', '-q', 'one');
    expect(() => git('merge', '-q', '--no-edit', 'two')).not.toThrow();
  });

  it('does not commit over uncommitted edits to the backlog', () => {
    buildOnBranch();
    mergeOnRemote('merge');
    write(`${backlog()}\n### Someone's unsaved item here\n`);
    const r = crossOff(dir);
    expect(r.crossed).toEqual([]);
    expect(r.problem).toMatch(/uncommitted changes/);
    expect(backlog()).toContain("Someone's unsaved item here");
    expect(backlog()).not.toContain('~~');
  });

  it('when the fetch fails, uses the last fetched copy and says so', () => {
    buildOnBranch();
    mergeOnRemote('merge');
    git('fetch', '-q', 'origin');
    git('remote', 'set-url', 'origin', join(tmp, 'gone.git'));
    const r = crossOff(dir);
    expect(r.crossed).toEqual(['Export reports as CSV files']);
    expect(r.problem).toMatch(/could not fetch origin\/main/);
  });

  it('with no remote, the local main branch is the main branch', () => {
    git('remote', 'remove', 'origin');
    expect(mainRef(dir)).toMatchObject({ ref: 'main', remote: null });
    buildOnBranch();
    expect(crossOff(dir).crossed).toEqual([]);
    git('switch', '-q', 'main');
    git('merge', '-q', 'feature');
    const r = crossOff(dir);
    expect(r.crossed).toEqual(['Export reports as CSV files']);
    expect(report(r)).toMatch(/the local main branch \(this project has no remote\)/);
  });

  it('with no remote and no main branch, crosses nothing off and says why', () => {
    git('remote', 'remove', 'origin');
    git('branch', '-m', 'main', 'trunk');
    buildOnBranch();
    const r = crossOff(dir);
    expect(r.crossed).toEqual([]);
    expect(r.problem).toMatch(/no remote and no main or master branch/);
  });

  it("the project's commit hooks do not stop the cross-off commit", () => {
    buildOnBranch();
    mergeOnRemote('merge');
    writeFileSync(join(dir, '.git', 'hooks', 'commit-msg'), '#!/bin/sh\necho "bad msg" >&2\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    git('config', 'commit.gpgsign', 'true');
    git('config', 'gpg.program', 'false');
    expect(crossOff(dir)).toMatchObject({ crossed: ['Export reports as CSV files'], committed: true });
  });

  it('when the commit fails, puts the file back', () => {
    buildOnBranch();
    mergeOnRemote('merge');
    writeFileSync(join(dir, '.git', 'index.lock'), '');
    const before = backlog();
    const r = crossOff(dir);
    expect(r.crossed).toEqual([]);
    expect(r.problem).toMatch(/the commit failed/);
    expect(backlog()).toBe(before);
    rmSync(join(dir, '.git', 'index.lock'));
    expect(git('status', '--porcelain')).toBe('');
  });
});

describe('start-build.js', () => {
  const start = (words, env = {}) =>
    spawnSync(process.execPath, [START, words], { cwd: dir, env: { ...process.env, CLAUDE_CODE_SESSION_ID: '', SIGNAL_SPRINT: '', ...env }, encoding: 'utf8' }).stdout;

  it('crosses off what reached main before it starts the build, and says so', () => {
    buildOnBranch();
    mergeOnRemote('merge');
    const out = start('Print a report header line');
    expect(out).toMatch(/crossed off 1 item/);
    expect(out).toMatch(/before you build "Print a report header line"/);
    expect(backlog()).toContain('### ~~Export reports as CSV files~~');
  });

  it('inside a sprint it leaves crossing off to the sprint', () => {
    buildOnBranch();
    mergeOnRemote('merge');
    const out = start('Print a report header line', { SIGNAL_SPRINT: '1' });
    expect(out).not.toMatch(/crossed off/);
    expect(backlog()).not.toContain('~~');
  });

  it('says a built item is built and not to build it again', () => {
    buildOnBranch();
    const out = start('Export reports as CSV files');
    expect(out).toMatch(/is already built/);
    expect(out).toMatch(/Do not build it again/);
    expect(out).not.toMatch(/no open backlog item matches/);
  });

  it('says a crossed-off item is done, rather than asking for it to be filed again', () => {
    buildOnBranch();
    mergeOnRemote('merge');
    start('Print a report header line');
    const out = start('Export reports as CSV files');
    expect(out).toMatch(/"Export reports as CSV files" is done: it is crossed off/);
    expect(out).not.toMatch(/no open backlog item matches/);
  });
});

describe('the CLI', () => {
  it('prints what is waiting, and a plain line when nothing is', () => {
    const cli = () => spawnSync(process.execPath, [CLI, '--no-fetch'], { cwd: dir, encoding: 'utf8' }).stdout;
    expect(cli()).toMatch(/no item in .planning\/BACKLOG.md or BUGS.md is built and waiting/);
    buildOnBranch();
    expect(cli()).toMatch(/1 item is built and waiting/);
  });
});

// An item left at `Stopped:` whose branch was merged later: nothing else would ever point it out.
describe('an item that ends in Stopped: although its work is on main', () => {
  const STOP = 'Stopped: 2026-12-01. Done: the export, committed, not pushed. Not done: the push, which waits for the person.';
  const CSV = 'Export reports as CSV files';
  const SIZED = 'Users want CSV.\n\nPicked: As asked\nFiles: `csv.js`\nChecks:\n- `tests/csv.test.js`\n';
  const told = () => crossOff(dir, {}).stopped.map((s) => s.label);
  /** On a branch: the pick, then the code, then the stop in a commit of its own, as /sig:build does. */
  const stopOnBranch = ({ code = 'csv.js', stop = STOP, sized = SIZED } = {}) => {
    git('switch', '-q', '-c', 'feature');
    write(backlog().replace('Users want CSV.\n', sized));
    commitAll('Pick a size');
    if (code) {
      writeFileSync(join(dir, code), 'x\n');
      commitAll('Code');
    }
    write(backlog().replace(sized, `${sized}\n${stop}\n`));
    commitAll('Stopped');
  };

  for (const how of ['merge', 'squash', 'rebase'])
    it(`tells about it after a ${how}, and changes nothing`, () => {
      stopOnBranch();
      expect(told()).toEqual([]); // still only on the branch
      mergeOnRemote(how);
      const before = backlog();
      const head = git('rev-parse', 'HEAD');
      const r = crossOff(dir, {});
      expect(r).toMatchObject({ crossed: [], waiting: [], problem: null, stopped: [{ label: CSV, line: STOP }] });
      expect(report(r)).toMatch(/1 open item ends in a `Stopped:` line, and work on it seems to have reached origin\/main:\n- Export reports as CSV files \(BACKLOG\.md line 5\): Stopped: 2026-12-01/);
      expect(report(r)).toMatch(/Nothing was changed\. Tell the person[\s\S]*add a `Built:` line[\s\S]*add a dated `Reopened:` line/);
      expect(backlog()).toBe(before);
      expect(git('rev-parse', 'HEAD')).toBe(head);
    });

  it('tells about it when /sig:build starts on another item', () => {
    stopOnBranch();
    mergeOnRemote('merge');
    const r = spawnSync(process.execPath, [START, 'Print a report header line'], { cwd: dir, encoding: 'utf8', env: { ...process.env, SIGNAL_SPRINT: '', CLAUDE_CODE_SESSION_ID: '' } });
    expect(r.stdout).toMatch(/1 open item ends in a `Stopped:` line/);
  });

  it('tells about a bug in BUGS.md, and about an item with no Files: list when its merge brought code', () => {
    writeFileSync(join(dir, '.planning', 'BUGS.md'), '# Bugs\n\n## Totals are wrong by one\n\n**Status:** confirmed\n\nOff by one.\n');
    commitAll('A bug');
    git('switch', '-q', '-c', 'feature');
    writeFileSync(join(dir, 'totals.js'), 'x\n');
    const p = join(dir, '.planning', 'BUGS.md');
    writeFileSync(p, readFileSync(p, 'utf8') + `\n${STOP}\n`);
    commitAll('Stopped');
    mergeOnRemote('merge');
    expect(told()).toEqual(['Totals are wrong by one (BUGS.md)']);
  });

  it('says nothing when no work came with the line', () => {
    stopOnBranch({ code: null });
    mergeOnRemote('merge');
    expect(told()).toEqual([]);
  });

  it('says nothing when the code merged with it is not in the item\'s Files: list', () => {
    stopOnBranch({ code: 'header.js' });
    mergeOnRemote('merge');
    expect(told()).toEqual([]);
  });

  it('after a rebase, is not misled by another item picked at the same size later', () => {
    stopOnBranch();
    write(backlog().replace('A header on every report.\n', 'A header on every report.\n\nPicked: As asked\n'));
    git('add', '-A');
    git('commit', '-q', '--amend', '--no-edit'); // the other pick comes after the code, with the stop
    mergeOnRemote('rebase');
    expect(told()).toEqual([CSV]);
  });

  it('says nothing for a rebase that brought only the records', () => {
    stopOnBranch({ code: null });
    mergeOnRemote('rebase');
    expect(told()).toEqual([]);
  });

  it('says nothing about an item a sprint stopped: it kept none of the work', () => {
    stopOnBranch({ stop: 'Stopped: 2026-12-01, by the sprint after 3 attempts. Nothing from them was kept. The last one failed because the tests fail' });
    mergeOnRemote('merge');
    expect(told()).toEqual([]);
  });

  it('stops saying it once the item has a later Built:, Reopened: or Stopped: line', () => {
    stopOnBranch();
    mergeOnRemote('merge');
    const at = backlog();
    for (const line of ['Built: the export.', 'Reopened: 2026-12-02. The header is left.', 'Stopped: 2026-12-03. The header is half done.']) {
      write(at.replace(STOP, `${STOP}\n${line}`));
      expect(told(), line).toEqual([]);
    }
  });
});
