// tests/sprint.test.js — the sprint runner (plugin/tools/lib/sprint.js, `/sig:sprint`).
// No test starts a real Claude session: `tests/fixtures/sprint/fake-claude.mjs` stands in for it and
// does what a session would (edit, mark done, commit) according to SPRINT_FAKE.

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addLineToItem, chooseItems, parseArgs, runSprint } from '../plugin/tools/lib/sprint.js';
import { gitEnv } from '../plugin/tools/lib/git-env.js';
import { BUGS_MARK } from '../plugin/tools/lib/open-items.js';

const FAKE = join(import.meta.dirname, 'fixtures', 'sprint', 'fake-claude.mjs');

const item = (title, picked = true) =>
  `### ${title}\nWanted because a user asked.\n\n` + (picked ? 'Picked: As asked\nFiles: `src/`, `broken`, `leftover.txt`\nChecks:\n- it exists; not testable by code (a fixture)\n' : '');
const BACKLOG = `# Backlog\n\n## Work\n\n${item('Alpha')}\n${item('Beta')}\n${item('Gamma', false)}`;

let root;
let fakeDir;
const git = (...a) => spawnSync('git', a, { cwd: root, env: gitEnv(root), encoding: 'utf8' });
const calls = () =>
  existsSync(join(fakeDir, 'calls.jsonl'))
    ? readFileSync(join(fakeDir, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
const backlog = () => readFileSync(join(root, '.planning', 'BACKLOG.md'), 'utf8');
const sprint = (fake, opts = {}) => {
  rmSync(join(fakeDir, 'calls.jsonl'), { force: true }); // each run's actions count from its own first call
  process.env.SPRINT_FAKE = fake;
  process.env.SPRINT_FAKE_DIR = fakeDir;
  const said = [];
  const r = runSprint(root, { claude: FAKE, testCommand: 'test ! -e broken', ...opts }, (l) => said.push(l));
  return { ...r, said: said.join('\n') };
};

beforeEach(() => {
  chmodSync(FAKE, 0o755);
  root = mkdtempSync(join(tmpdir(), 'sprint-proj-'));
  fakeDir = mkdtempSync(join(tmpdir(), 'sprint-fake-'));
  mkdirSync(join(root, '.planning'));
  writeFileSync(join(root, '.planning', 'BACKLOG.md'), BACKLOG);
  writeFileSync(join(root, '.gitignore'), '.env\n');
  writeFileSync(join(root, '.env'), 'SECRET=keep-me\n');
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
});
afterEach(async () => {
  // Every test here is synchronous: let the worker answer vitest between them, or a slow run times out.
  await new Promise((r) => setImmediate(r));
  rmSync(root, { recursive: true, force: true });
  rmSync(fakeDir, { recursive: true, force: true });
  delete process.env.SPRINT_FAKE;
  delete process.env.SPRINT_FAKE_DIR;
});

describe('choosing and recording items', () => {
  it('takes open items with a Picked: line in file order, and names the rest it skips', () => {
    const md = BACKLOG + '\n### ~~Done one~~ · **DONE — 2026-01-01**\nPicked: As asked\n';
    expect(chooseItems(md, []).items.map((e) => e.title)).toEqual(['Alpha', 'Beta']);
    const named = chooseItems(md, ['gamma', 'Nope', 'Done one']);
    expect(named.items).toEqual([]);
    expect(named.skipped.join('\n')).toMatch(/Gamma.*no `Picked:` line/);
    expect(named.skipped.join('\n')).toMatch(/Nope.*no item with that exact title/);
    expect(named.skipped.join('\n')).toMatch(/Done one.*already done/);
  });

  it('skips an item stopped earlier unless it is named', () => {
    const md = addLineToItem(BACKLOG, 'Alpha', 'Stopped: 2026-01-01, by the sprint.');
    expect(chooseItems(md, []).items.map((e) => e.title)).toEqual(['Beta']);
    expect(chooseItems(md, ['Alpha']).items.map((e) => e.title)).toEqual(['Alpha']);
  });

  it('adds a line at the end of the named item, before the next one', () => {
    const md = addLineToItem(BACKLOG, 'Alpha', 'Stopped: here.');
    const lines = md.split('\n');
    expect(lines[lines.indexOf('Stopped: here.') + 2]).toBe('### Beta');
    expect(lines[lines.indexOf('Stopped: here.') - 1]).toMatch(/not testable by code/);
  });

  it('reads its options and refuses unknown ones', () => {
    expect(parseArgs(['--retries', '1', '--budget-usd', '3', 'Alpha', 'Beta'])).toMatchObject({ retries: 1, budgetUsd: 3, titles: ['Alpha', 'Beta'] });
    expect(parseArgs(['--bogus'])).toMatch(/Unknown option --bogus/);
    expect(parseArgs(['--retries', 'x'])).toMatch(/needs a number/);
  });
});

describe('refusing to start', () => {
  it('refuses a tree with any change, untracked files included, and builds nothing', () => {
    writeFileSync(join(root, 'new.txt'), 'x');
    const r = sprint('build');
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/uncommitted changes/);
    expect(calls()).toEqual([]);
  });

  it('refuses when the tests already fail', () => {
    writeFileSync(join(root, 'broken'), 'x');
    git('add', '-A');
    git('commit', '-q', '-m', 'break');
    const r = sprint('build');
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/tests already fail/);
    expect(calls()).toEqual([]);
  });

  it('refuses when running the tests leaves a file behind (and leaves it for the person to see)', () => {
    const r = sprint('build', { testCommand: 'touch out.log' });
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/leaves files changed or new[\s\S]*out\.log/);
    expect(existsSync(join(root, 'out.log'))).toBe(true);
    expect(calls()).toEqual([]);
  });

  it('says so when no item is sized', () => {
    writeFileSync(join(root, '.planning', 'BACKLOG.md'), `# Backlog\n\n## Work\n\n${item('Gamma', false)}`);
    git('commit', '-qam', 'unsized');
    const r = sprint('build');
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/none is open with a `Picked:` line/);
  });
});

describe('a sprint', () => {
  it('keeps a built item open, crosses off what is already on main before it starts, and its sessions do not', () => {
    // An item built earlier and merged: its Built: line is on main, its heading still open.
    writeFileSync(join(root, '.planning', 'BACKLOG.md'), BACKLOG + '\n### Merged earlier item\nDone before.\n\nBuilt: it, earlier.\n');
    git('commit', '-q', '-am', 'merged earlier');
    const r = sprint('build');
    expect(r.said).toMatch(/crossed off 1 item whose work is on the local main branch/);
    expect(backlog()).toMatch(/^### ~~Merged earlier item~~ · \*\*DONE — \d{4}-\d{2}-\d{2}\*\*$/m);
    expect(backlog()).toMatch(/^### Alpha$/m);
    expect(calls()[0].sprint).toBe('1');
    expect(r.text).toMatch(/stays open with its `Built:` line; the next \/sig:build or sprint crosses it off once the branch is merged into main/);
  });

  it('marks a built bug fixed before it starts, when its Built: line is on main', () => {
    writeFileSync(join(root, '.planning', 'BUGS.md'), '# Bugs\n\n## Sidebar times never update\n\n**Status:** needs-triage\n\nBuilt: they tick, earlier.\n\n---\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'bug built earlier');
    const r = sprint('build');
    expect(r.said).toMatch(/crossed off 1 item whose work is on the local main branch \(this project has no remote\):\n- Sidebar times never update \(BUGS\.md\)/);
    expect(readFileSync(join(root, '.planning', 'BUGS.md'), 'utf8')).toMatch(/^\*\*Status:\*\* fixed \d{4}-\d{2}-\d{2}: built, and on main \(was: needs-triage\)$/m);
  });

  it('sends back a session that crossed its own item off', () => {
    const r = sprint('strike,build,build', { titles: ['Alpha'] });
    expect(r.text).toMatch(/you crossed off "Alpha" in its heading/);
  });

  it('builds each picked item on a new sprint branch, in a fresh headless session with this plugin', () => {
    const r = sprint('build,build');
    expect(r.ok).toBe(true);
    expect(git('branch', '--show-current').stdout.trim()).toMatch(/^sprint\/\d{4}-\d{2}-\d{2}$/);
    expect(backlog()).toMatch(/^### Alpha\n[\s\S]*?^Built: it/m);
    expect(backlog()).toMatch(/^### Beta\n[\s\S]*?^Built: it/m);
    expect(r.text).toMatch(/2 built, 0 stopped, \$1\.00 in all/);
    expect(r.text).toMatch(/Nothing was pushed or merged/);
    const [a, b] = calls();
    expect(a.argv.slice(0, 2)).toEqual(['-p', '/sig:build Alpha']);
    expect(b.argv.slice(0, 2)).toEqual(['-p', '/sig:build Beta']);
    expect(a.argv.join(' ')).toMatch(/--output-format json --permission-mode auto --plugin-dir \S/);
    expect(a.env).toEqual([]); // no VITEST* and no calling session's id reach the child
    expect(git('status', '--porcelain').stdout).toBe('');
    expect(git('log', '--oneline', 'main').stdout.trim().split('\n')).toHaveLength(1); // main untouched
  });

  it('a new sprint branch does not report items from a deleted branch of the same name', () => {
    sprint('build,build');
    const branch = git('branch', '--show-current').stdout.trim();
    git('switch', '-q', 'main');
    git('branch', '-q', '-D', branch);
    const r = sprint('build,build');
    expect(git('branch', '--show-current').stdout.trim()).toBe(branch);
    expect(r.text).toMatch(/2 built, 0 stopped/);
  });

  it('tells every session to stay on the sprint branch and not push', () => {
    sprint('build,build');
    for (const c of calls()) expect(c.argv[c.argv.indexOf('--append-system-prompt') + 1]).toMatch(/Stay on the branch sprint\/\S+ .*Do not push, open a pull request or merge\./);
  });

  it('fails an attempt whose session left the sprint branch, and goes back to it before undoing', () => {
    const r = sprint('wander', { retries: 0, maxItems: 1 });
    expect(r.text).toMatch(/STOPPED Alpha[\s\S]*left the sprint branch \(it ended on elsewhere\)/);
    expect(git('branch', '--show-current').stdout.trim()).toMatch(/^sprint\//);
    expect(git('log', '-1', '--format=%s', 'elsewhere').stdout.trim()).toBe('Build Alpha elsewhere'); // the other branch is left alone
    expect(backlog()).toMatch(/Stopped: .*left the sprint branch \(it ended on elsewhere\)$/m);
  });

  it('stops the whole sprint, undoing nothing, when it cannot get back to the sprint branch', () => {
    const mainBefore = git('rev-parse', 'main').stdout.trim();
    const r = sprint('vanish', { retries: 2 });
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/could not switch back, so it stopped the sprint without undoing anything/);
    expect(calls()).toHaveLength(1); // no retry, no next item
    expect(git('rev-parse', 'main').stdout.trim()).toBe(mainBefore);
    expect(readFileSync(join(root, '.env'), 'utf8')).toBe('SECRET=keep-me\n');
    const state = git('rev-parse', '--git-path', 'signal-sprint').stdout.trim();
    expect(existsSync(join(root, state, 'current.json'))).toBe(true);
  });

  it('does not keep an attempt that rewrote the branch, and the undo brings the earlier item back', () => {
    const r = sprint('build,rewind', { retries: 0 });
    expect(r.text).toMatch(/STOPPED Beta[\s\S]*rewrote the branch's history/);
    expect(backlog()).toMatch(/^### Alpha\n[\s\S]*?^Built: it/m);
  });

  it('refuses to start elsewhere while a sprint is interrupted on another branch', () => {
    sprint('build', { maxItems: 1 });
    const branch = git('branch', '--show-current').stdout.trim();
    const state = git('rev-parse', '--git-path', 'signal-sprint').stdout.trim();
    writeFileSync(join(root, state, 'current.json'), JSON.stringify({ branch, title: 'Beta', base: git('rev-parse', 'HEAD').stdout.trim() }));
    git('switch', '-q', 'main');
    const r = sprint('build');
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(new RegExp(`interrupted on branch ${branch.replace('/', '\\/')}, while building "Beta"`));
    expect(existsSync(join(root, state, 'current.json'))).toBe(true);
    expect(calls()).toEqual([]);
  });

  it('never throws away an item the log already kept, even if the run died before tidying up', () => {
    sprint('build', { maxItems: 1 });
    const branch = git('branch', '--show-current').stdout.trim();
    const state = git('rev-parse', '--git-path', 'signal-sprint').stdout.trim();
    // As if the run died after keeping Alpha but before removing current.json.
    writeFileSync(join(root, state, 'current.json'), JSON.stringify({ branch, title: 'Alpha', base: git('rev-parse', 'HEAD~1').stdout.trim() }));
    const r = sprint('build', { discardInterrupted: true });
    expect(backlog()).toMatch(/^### Alpha\n[\s\S]*?^Built: it/m);
    expect(r.text).toMatch(/2 built/);
  });

  it('names the tool calls Claude Code refused when an attempt fails', () => {
    const r = sprint('denied', { retries: 0, maxItems: 1 });
    expect(r.text).toMatch(/committed nothing \(Claude Code also refused 2 tool calls under the auto permission mode: Bash\)/);
  });

  it('throws a failed attempt away and retries, telling the new session why', () => {
    const r = sprint('broken,build,build');
    expect(r.ok).toBe(true);
    expect(existsSync(join(root, 'broken'))).toBe(false);
    expect(r.text).toMatch(/BUILT {3}Alpha \(2 attempts/);
    const retry = calls()[1].argv;
    expect(retry[retry.indexOf('--append-system-prompt') + 1]).toMatch(/thrown away because the tests fail/);
  });

  it('stops an item after its last attempt with a committed Stopped: line, and goes on to the next', () => {
    const r = sprint('broken,broken,build', { retries: 1 });
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/STOPPED Alpha \(2 attempts/);
    expect(r.text).toMatch(/BUILT {3}Beta/);
    expect(backlog()).toMatch(/### Alpha\n[\s\S]*Stopped: \d{4}-\d{2}-\d{2}, by the sprint after 2 attempts\. Nothing from them was kept\. The last one failed because the tests fail \(`test ! -e broken`\)$/m);
    expect(git('status', '--porcelain').stdout).toBe('');
    expect(git('log', '-1', '--format=%s', 'HEAD~1').stdout.trim()).toBe('Sprint: stop "Alpha"');
  }, 20000);

  it('does not keep work left uncommitted, and the undo leaves ignored files alone', () => {
    const r = sprint('dirty,dirty', { retries: 0, maxItems: 1 });
    expect(r.text).toMatch(/STOPPED Alpha/);
    expect(r.text).toMatch(/uncommitted changes \(leftover\.txt\)/);
    expect(existsSync(join(root, 'leftover.txt'))).toBe(false);
    expect(readFileSync(join(root, '.env'), 'utf8')).toBe('SECRET=keep-me\n');
  });

  it('names the first uncommitted file whole, even when its change is unstaged', () => {
    writeFileSync(join(root, 'tracked.txt'), 'a\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'tracked');
    process.env.SPRINT_FAKE_EDIT = 'tracked.txt';
    try {
      const r = sprint('dirty', { retries: 0, maxItems: 1 });
      expect(r.text).toMatch(/uncommitted changes \(tracked\.txt, leftover\.txt\)/);
    } finally {
      delete process.env.SPRINT_FAKE_EDIT;
    }
  });

  it('does not quote an old Stopped: line as the reason when an item stopped before is run again', () => {
    writeFileSync(join(root, '.planning', 'BACKLOG.md'), addLineToItem(BACKLOG, 'Alpha', 'Stopped: 2026-01-01, by the sprint. Old reason.'));
    git('commit', '-qam', 'stopped before');
    const r = sprint('nodone', { retries: 0, titles: ['Alpha'] });
    expect(r.text).toMatch(/STOPPED Alpha[\s\S]*has no new `Built:` line/);
    expect(r.text).not.toMatch(/Old reason/);
  });

  it('does not keep an item that got no new Built: line', () => {
    const r = sprint('nodone', { retries: 0, maxItems: 1 });
    expect(r.text).toMatch(/STOPPED Alpha[\s\S]*has no new `Built:` line/);
    expect(existsSync(join(root, 'src', 'alpha.txt'))).toBe(false);
  });

  it('does not keep a session that ended in an error or ran out of time', () => {
    expect(sprint('error', { retries: 0, maxItems: 1 }).text).toMatch(/ended in an error/);
    expect(sprint('hang', { retries: 0, minutes: 0.02, titles: ['Beta'] }).text).toMatch(/ran past 0\.02 minutes/);
  }, 20000);

  it('runs the end-of-build check itself, sends the session back once, and keeps it when the limit is filed', () => {
    const r = sprint('limit,filelimit,build');
    const [, resume] = calls();
    expect(resume.argv).toContain('--resume');
    expect(resume.argv[1]).toMatch(/unicode input is not handled yet/);
    expect(backlog()).toMatch(/### Unicode input follow-up/);
    expect(r.text).toMatch(/BUILT {3}Alpha \(1 attempt/);
    expect(r.text).not.toMatch(/Check this one/);
  });

  it('does not check again when the session\'s own end-of-build check already ran', () => {
    const r = sprint('hooked', { maxItems: 1 });
    expect(calls()).toHaveLength(1); // no second, resumed session
    expect(r.text).toMatch(/BUILT {3}Alpha/);
    expect(r.text).not.toMatch(/Check this one/);
  });

  it('gives each session an id of its own, so its own check and the sprint\'s share one note', () => {
    sprint('build,build');
    const ids = calls().map((c) => c.argv[c.argv.indexOf('--session-id') + 1]);
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(ids).size).toBe(2);
  });

  it('keeps the work but reports it when the check still objects after the send-back', () => {
    const r = sprint('limit,repeat', { maxItems: 1 });
    expect(r.text).toMatch(/BUILT {3}Alpha/);
    expect(r.text).toMatch(/Check this one: the end-of-build check still objected/);
  });

  it('a second run continues an interrupted one: the item restarts from its own start commit', () => {
    sprint('build', { maxItems: 1 }); // Alpha built on the sprint branch
    const branch = git('branch', '--show-current').stdout.trim();
    const base = git('rev-parse', 'HEAD').stdout.trim();
    // Beta was mid-build when the run died: a commit and an uncommitted file.
    writeFileSync(join(root, 'half.txt'), 'x');
    git('add', '-A');
    git('commit', '-q', '-m', 'half of Beta');
    writeFileSync(join(root, 'more.txt'), 'x');
    const state = git('rev-parse', '--git-path', 'signal-sprint').stdout.trim();
    writeFileSync(join(root, state, 'current.json'), JSON.stringify({ branch, title: 'Beta', base }));

    const refused = sprint('build,build');
    expect(refused.ok).toBe(false);
    expect(refused.text).toMatch(/interrupted while building "Beta"[\s\S]*commit \w+ half of Beta[\s\S]*more\.txt[\s\S]*--discard-interrupted/);
    expect(existsSync(join(root, 'half.txt'))).toBe(true); // nothing thrown away without being told
    expect(existsSync(join(root, 'more.txt'))).toBe(true);
    expect(calls()).toEqual([]);

    const r = sprint('build,build', { discardInterrupted: true });
    expect(r.said).toMatch(/"Beta" was interrupted and starts again/);
    expect(calls().map((c) => c.argv[1])).toEqual(['/sig:build Beta']); // Alpha, already built, is not run again
    expect(existsSync(join(root, 'half.txt'))).toBe(false);
    expect(existsSync(join(root, 'more.txt'))).toBe(false);
    expect(r.text).toMatch(/2 built, 0 stopped/);
    expect(git('branch', '--show-current').stdout.trim()).toBe(branch);
  }, 20000);
});

describe('Signal\'s own test record, .planning/TEST-RUN.json', () => {
  const record = () => join(root, '.planning', 'TEST-RUN.json');

  it('does not stop a sprint from starting, and is still there after a failed attempt is undone', () => {
    writeFileSync(record(), '{"mine":true}\n');
    const r = sprint('denied', { maxItems: 1, retries: 0 });
    expect(r.text).toMatch(/STOPPED Alpha \(1 attempt,/);
    expect(readFileSync(record(), 'utf8')).toBe('{"mine":true}\n');
    expect(git('ls-files', '.planning').stdout).not.toMatch(/TEST-RUN/);
  });

  it('does not cost a good attempt in a project at EXECUTE, where the commit hook makes the session write it', () => {
    writeFileSync(join(root, '.planning', 'STATE.md'), '---\nschema_version: 1\nphase: EXECUTE\n---\n');
    writeFileSync(join(root, 'package.json'), '{"scripts":{"test":"true"}}\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'mid-epic');
    const r = sprint('testrun', { maxItems: 1 });
    expect(JSON.parse(readFileSync(join(fakeDir, 'hook.jsonl'), 'utf8'))).toEqual({ before: 2, after: 0 });
    expect(git('status', '--porcelain').stdout).toBe('?? .planning/TEST-RUN.json\n');
    expect(r.text).toMatch(/BUILT {3}Alpha \(1 attempt,/);
  });

  it('is the only file left out, in a project that sits in a subfolder too', () => {
    const sub = join(root, 'app');
    mkdirSync(join(sub, '.planning'), { recursive: true });
    writeFileSync(join(sub, '.planning', 'BACKLOG.md'), BACKLOG);
    git('add', '-A');
    git('commit', '-q', '-m', 'sub');
    writeFileSync(join(sub, '.planning', 'TEST-RUN.json'), '{}');
    writeFileSync(join(sub, '.planning', 'notes.md'), 'x');
    writeFileSync(join(root, 'other.txt'), 'x');
    const r = runSprint(sub, { claude: FAKE, testCommand: 'true' });
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/app\/\.planning\/notes\.md/);
    expect(r.text).toMatch(/other\.txt/);
    expect(r.text).not.toMatch(/TEST-RUN/);
  });
});

describe('bugs from BUGS.md', () => {
  const sized = 'Picked: As asked\nFiles: `src/`, `broken`\nChecks:\n- it is gone; not testable by code (a fixture)\n';
  const bugsPath = () => join(root, '.planning', 'BUGS.md');
  const bugs = () => readFileSync(bugsPath(), 'utf8');
  const CLASSIC = `# Bugs

| Bug | Status |
|---|---|
| times | open |

## Sidebar times never update

**Status:** needs-triage

They stay put.

${sized}
### Steps

Wait a minute.

---

## Old crash

**Status:** fixed in PR #9

Gone.
`;
  const SECTIONS = `# Bugs\n\n## Sidebar\n\n### Times never update\nThey stay put.\n\n${sized}\n### Unsized bug\nIt is there.\n`;
  const write = (md) => {
    writeFileSync(bugsPath(), md);
    git('add', '-A');
    git('commit', '-q', '-m', 'bugs');
  };

  it('builds a picked bug after the backlog items, in either shape of the file', () => {
    for (const [md, title] of [[CLASSIC, 'Sidebar times never update'], [SECTIONS, 'Times never update']]) {
      write(md);
      const r = sprint('build,build,build');
      expect(calls().map((c) => c.argv[1])).toEqual(['/sig:build Alpha', '/sig:build Beta', `/sig:build ${title}`]);
      expect(r.text).toMatch(new RegExp(`BUILT {3}${title} \\(BUGS\\.md\\) \\(1 attempt`));
      expect(r.text).not.toMatch(/Check this one/); // the end-of-build check found the bug, sized, in BUGS.md
      expect(bugs()).toMatch(/^Built: it/m);
      git('switch', '-q', 'main');
    }
  }, 20000);

  it('stops a bug with a committed line in its own text, above its subheading', () => {
    write(CLASSIC);
    const r = sprint('broken', { retries: 0, titles: ['sidebar times never update'] });
    expect(r.text).toMatch(/STOPPED Sidebar times never update \(BUGS\.md\)/);
    expect(bugs()).toMatch(/\(a fixture\)\nStopped: \d{4}-\d{2}-\d{2}, by the sprint[^\n]*\n\n### Steps/);
    expect(git('status', '--porcelain').stdout).toBe('');
    expect(git('show', '--format=', '--name-only', 'HEAD').stdout.trim()).toBe('.planning/BUGS.md');
  });

  it('adds the line above the rule that divides a classic bug from the next', () => {
    const md = CLASSIC.replace(/### Steps[\s\S]*?(?=---)/, '');
    expect(addLineToItem(md, 'Sidebar times never update', 'Stopped: here.', { bugs: true })).toMatch(/\(a fixture\)\nStopped: here\.\n\n---\n\n## Old crash/);
  });

  it('refuses a title two items share, and a bug that is finished or unsized', () => {
    const both = BACKLOG + BUGS_MARK + SECTIONS.replace('Times never update', 'Alpha');
    for (const titles of [[], ['Alpha']]) {
      const r = chooseItems(both, titles);
      expect(r.items.map((e) => e.title)).not.toContain('Alpha');
      expect(r.skipped.join('\n')).toMatch(/"Alpha" \(BACKLOG\.md line \d+\): BUGS\.md line \d+ has the same title; reword one/);
    }
    expect(chooseItems(BACKLOG + BUGS_MARK + CLASSIC, ['Old crash']).skipped[0]).toMatch(/already done/);
    expect(chooseItems(BACKLOG + BUGS_MARK + SECTIONS, ['Unsized bug']).skipped[0]).toMatch(/no `Picked:` line/);
  });

  it('a finished item elsewhere with the same title does not block an open bug', () => {
    const md = BACKLOG.replace('### Alpha', '### ~~Alpha~~ · **DONE — 2026-01-01**') + BUGS_MARK + SECTIONS.replace('Times never update', 'Alpha');
    expect(chooseItems(md, ['Alpha']).items).toMatchObject([{ title: 'Alpha', file: 'BUGS.md' }]);
  });
});

describe('what one item does to the next', () => {
  it('skips an item an earlier session built or reworded, and one named twice', () => {
    let r = sprint('both');
    expect(r.said).toMatch(/Skipped "Beta": it was built with an earlier item/);
    expect(calls()).toHaveLength(1);
    git('switch', '-q', 'main');
    r = sprint('reword');
    expect(r.ok).toBe(true);
    expect(r.said).toMatch(/Skipped "Beta": it is no longer in BACKLOG\.md under that title/);
    git('switch', '-q', 'main');
    sprint('build', { titles: ['Alpha', 'alpha'] });
    expect(calls()).toHaveLength(1);
  }, 20000);

  const hookThat = (script) => {
    const p = join(root, '.git', 'hooks', 'commit-msg');
    mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
    writeFileSync(p, `#!/bin/sh\n${script}\n`);
    chmodSync(p, 0o755);
  };
  it('a commit hook that refuses the Stopped: commit costs the next item nothing', () => {
    hookThat('! grep -q "^Sprint: stop" "$1"');
    const r = sprint('nodone,build', { retries: 0 });
    expect(r.text).toMatch(/STOPPED Alpha[\s\S]*BUILT {3}Beta/);
    expect(backlog()).toMatch(/^Stopped: /m);
    expect(git('log', '--format=%s').stdout).toMatch(/^Sprint: stop "Alpha"$/m); // its own commit, not swept into Beta's
    expect(git('status', '--porcelain').stdout).toBe('');
  });

  it('refuses when git does not track the records: an attempt could not be undone', () => {
    git('rm', '-q', '-r', '--cached', '.planning');
    writeFileSync(join(root, '.gitignore'), '.env\n.planning/\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'ignore records');
    const r = sprint('build');
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/\.planning\/BACKLOG\.md is not in git/);
    expect(calls()).toEqual([]);
  });

  it('takes a title as the heading has it, and an item reopened after a stop', () => {
    const md = BACKLOG.replace('### Alpha', '### #12 — Rename `user_id` column · **hygiene**');
    expect(chooseItems(md, ['Rename `user_id` column', '#12 — Rename `user_id` column · **hygiene**']).skipped).toEqual([]);
    const stopped = addLineToItem(BACKLOG, 'Alpha', 'Stopped: 2026-01-01. Half done.');
    expect(chooseItems(addLineToItem(stopped, 'Alpha', 'Reopened: 2026-01-02. The rest.'), []).items.map((e) => e.title)).toEqual(['Alpha', 'Beta']);
  });

  it('keeps the line endings of a file with CRLF', () => {
    expect(addLineToItem(BACKLOG.replaceAll('\n', '\r\n'), 'Alpha', 'Stopped: here.')).not.toMatch(/[^\r]\n/);
  });
});

describe('/sig:sprint (the sizing session)', () => {
  it('runs start-build.js with no session id, so the end-of-build check does not fire in a session that builds nothing', () => {
    // A real sizing run (2026-12-08) was sent back over its own hand-over message, which buried the run command.
    const md = readFileSync(join(import.meta.dirname, '..', 'plugin', 'commands', 'sprint.md'), 'utf8');
    const calls = md.split('\n').filter((l) => l.includes('hooks/start-build.js'));
    expect(calls.length).toBeGreaterThan(0);
    for (const l of calls) expect(l).toMatch(/^CLAUDE_CODE_SESSION_ID= node /);
  });

  it('start-build.js leaves no note for the check when the session id is empty', () => {
    // Its own temp folder, so another test writing a note at the same moment cannot interfere.
    const tmp = mkdtempSync(join(tmpdir(), 'sprint-notes-'));
    try {
      const run = (id) =>
        spawnSync(process.execPath, [join(import.meta.dirname, '..', 'plugin', 'hooks', 'start-build.js'), 'Alpha'], {
          cwd: root,
          env: { ...process.env, TMPDIR: tmp, CLAUDE_CODE_SESSION_ID: id },
          encoding: 'utf8',
        });
      expect(run('').stdout).toMatch(/Alpha/);
      expect(readdirSync(tmp)).toEqual([]);
      run('some-session'); // the control: with an id, a note is written
      expect(readdirSync(tmp).filter((f) => f.startsWith('signal-build-note-'))).toHaveLength(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
