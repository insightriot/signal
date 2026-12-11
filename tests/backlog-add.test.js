// `/sig:add` files work where `/sig:build` and `/sig:sprint` find it (`plugin/tools/lib/backlog-add.js`).
// Every check the script makes is here, and the round trip: filed, found by /sig:build's matcher,
// read as unsized, taken by the sprint once it has a `Picked:` line, and counted as filed by the
// end-of-build check.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addEntry, addMode, appendWords, duplicatesOf, flatBugs, insertEntry, parseInput, quoteWords, sectionsOf, titleProblem } from '../plugin/tools/lib/backlog-add.js';
import { checkFiled, matchItem, parseEntries, shapeOf } from '../plugin/tools/lib/open-items.js';
import { chooseItems } from '../plugin/tools/lib/sprint.js';
import { gitEnv } from '../plugin/tools/lib/git-env.js';

const ROOT = join(import.meta.dirname, '..');
const SCRIPT = join(ROOT, 'plugin', 'tools', 'lib', 'backlog-add.js');
const DATE = '2026-12-11';

const BACKLOG = `# Backlog

## Reports

### Export reports as CSV files
Users want CSV.

### ~~Print a report header~~ · **DONE — 2026-11-01**
Built: done.

## Accounts

### Sign in with an emailed code
Codes by email.

\`\`\`
## not a section, inside a fence
\`\`\`
`;

let dir;
const git = (...a) => spawnSync('git', a, { cwd: dir, env: gitEnv(dir), encoding: 'utf8' });
const backlog = () => readFileSync(join(dir, '.planning', 'BACKLOG.md'), 'utf8');
const file = (o) => addEntry(dir, { date: DATE, words: 'The person said this.', ...o });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sig-add-'));
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'T');
  git('config', 'commit.gpgsign', 'false');
  mkdirSync(join(dir, '.planning'));
  writeFileSync(join(dir, '.planning', 'BACKLOG.md'), BACKLOG);
  git('add', '-A');
  git('commit', '-qm', 'start');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the title', () => {
  it.each([
    ['', /empty/],
    ['Two\nlines here', /line break/],
    ['~~Struck title here~~', /`~~`/],
    ['Show the DONE badge on cards', /"done"/],
    ['Show the done count per section', /"done"/],
    ['Reports · roadmap tag', /` · `/],
    ['# Heading title here', /starts with #/],
    ['CSV export', /too short/],
    ['x'.repeat(121), /120/],
  ])('refuses %j', (t, why) => expect(titleProblem(t)).toMatch(why));

  it('accepts a plain title', () => expect(titleProblem('Export reports as CSV files')).toBeNull());
});

describe("the person's words", () => {
  it('are quoted, so no line of theirs reads as a heading, a fence, a size or a record line', () => {
    const words = 'Please add it.\n## Not a section\n```\nPicked: As asked\nSizes:\nBuilt: nothing\nStopped: never\nFiles: `a.js`\n\nlast line';
    const md = insertEntry(BACKLOG, { section: 'Reports', entry: `### Add a words test entry\n${quoteWords(words)}\n` });
    const entries = parseEntries(md);
    const mine = entries.find((e) => e.title === 'Add a words test entry');
    expect(entries.filter((e) => e.level === 2).map((e) => e.heading)).toEqual(['Reports', 'Accounts']);
    expect(mine.body).toBe(quoteWords(words));
    expect(shapeOf(mine.body)).toEqual({ files: [], checks: [], drafted: false, picked: null });
    expect(/^\s*\**(?:Built|Stopped):/im.test(mine.body)).toBe(false);
    // Every word is kept, in order.
    expect(mine.body.split('\n').map((l) => l.replace(/^> ?/, '')).join('\n')).toBe(words);
  });
});

describe('duplicates', () => {
  const entries = parseEntries(BACKLOG);
  it('finds an open entry with the same title, ignoring case and spacing', () => {
    expect(duplicatesOf('export  REPORTS as csv files', entries).exact.map((e) => e.title)).toEqual(['Export reports as CSV files']);
  });
  it('finds a close one, and not a done one', () => {
    expect(duplicatesOf('Export the reports to CSV', entries).close.map((e) => e.title)).toEqual(['Export reports as CSV files']);
    expect(duplicatesOf('Print a report header again', entries)).toEqual({ exact: [], close: [] });
  });
});

describe('inserting into a section', () => {
  it('puts the entry at the end of its section and changes nothing else', () => {
    const md = insertEntry(BACKLOG, { section: 'reports', entry: '### New report item here\n> w\n' });
    expect(md.indexOf('### New report item here')).toBeGreaterThan(md.indexOf('Print a report header'));
    expect(md.indexOf('### New report item here')).toBeLessThan(md.indexOf('## Accounts'));
    expect(md.replace('### New report item here\n> w\n\n', '')).toBe(BACKLOG);
  });
  it('treats a heading inside a fence as text, and needs --new-section for a missing section', () => {
    expect(insertEntry(BACKLOG, { section: 'not a section, inside a fence', entry: '### x\n' })).toBeNull();
    const md = insertEntry(BACKLOG, { section: 'Billing', entry: '### Send invoices by email\n> w\n', newSection: true });
    expect(sectionsOf(md).map((s) => s.name)).toEqual(['Reports', 'Accounts', 'Billing']);
  });
  it('starts a missing file with its top heading', () => {
    expect(insertEntry('', { section: 'Accounts', entry: '### Login fails on Safari\n> w\n', newSection: true, top: '# Bugs' })).toBe('# Bugs\n\n## Accounts\n\n### Login fails on Safari\n> w\n');
  });
});

describe('which /sig:add a project gets', () => {
  it('is the classic one on the work store, or with an inbox and no BACKLOG.md', () => {
    expect(addMode(dir)).toBe('backlog');
    mkdirSync(join(dir, '.planning', 'work'));
    writeFileSync(join(dir, '.planning', 'work', 'WORK.md'), 'schema_version: 2\n');
    expect(addMode(dir)).toBe('store');
    expect(file({ title: 'Something new to build', section: 'Reports' })).toMatchObject({ ok: false, why: expect.stringMatching(/add-classic\.md/) });
    rmSync(join(dir, '.planning'), { recursive: true });
    mkdirSync(join(dir, '.planning'));
    writeFileSync(join(dir, '.planning', 'ISSUES-INBOX.md'), '# Inbox\n');
    expect(addMode(dir)).toBe('inbox');
    rmSync(join(dir, '.planning'), { recursive: true });
    expect(addMode(dir)).toBe('backlog');
  });
  it('the classic instructions it names exist', () => {
    expect(existsSync(join(ROOT, 'plugin', 'references', 'add-classic.md'))).toBe(true);
    expect(readFileSync(join(ROOT, 'plugin', 'commands', 'add.md'), 'utf8')).toMatch(/references\/add-classic\.md/);
  });
});

describe('filing', () => {
  it('writes, reads back and commits one file; the round trip reaches /sig:build and the sprint', () => {
    const r = file({ title: 'Email a weekly report summary', section: 'Reports', words: 'Every Monday, please.' });
    expect(r).toMatchObject({ ok: true, file: '.planning/BACKLOG.md', committed: true });
    expect(git('status', '--porcelain').stdout).toBe('');
    expect(git('log', '-1', '--format=%s').stdout.trim()).toBe('Backlog: add "Email a weekly report summary"');
    const md = backlog();
    expect(md).toContain(`### Email a weekly report summary\nFiled ${DATE} with /sig:add, in the person's words:\n\n> Every Monday, please.\n`);
    const target = matchItem('Email a weekly report summary', parseEntries(md)).target;
    expect(target).toMatchObject({ title: 'Email a weekly report summary', section: 'Reports', done: false });
    // Not sized: the sprint skips it until it has a Picked: line, then takes it.
    expect(chooseItems(md, ['Email a weekly report summary']).items).toEqual([]);
    const sized = md.replace('> Every Monday, please.\n', '> Every Monday, please.\n\nPicked: As asked\nFiles: `src/mail.js`\nChecks:\n- sends on Monday, in `test/mail.test.js`\n');
    expect(chooseItems(sized, ['Email a weekly report summary']).items.map((e) => e.title)).toEqual(['Email a weekly report summary']);
  });

  it('commits only its own file, leaving the person’s other changes alone', () => {
    writeFileSync(join(dir, 'notes.txt'), 'mine');
    git('add', 'notes.txt');
    expect(file({ title: 'Email a weekly report summary', section: 'Reports' }).committed).toBe(true);
    expect(git('show', '--name-only', '--format=', 'HEAD').stdout.trim()).toBe('.planning/BACKLOG.md');
    expect(git('status', '--porcelain').stdout).toBe('A  notes.txt\n');
  });

  it('refuses a repeat, a close match until told it is new, and secrets until told to keep them', () => {
    expect(file({ title: 'Export reports as CSV files', section: 'Reports' })).toMatchObject({ ok: false, why: expect.stringMatching(/already open .*line 5/) });
    expect(file({ title: 'Export the reports to CSV', section: 'Reports' })).toMatchObject({ ok: false, why: expect.stringMatching(/look close/) });
    expect(file({ title: 'Export the reports to CSV', section: 'Reports', notDuplicate: true }).ok).toBe(true);
    const secret = 'key ghp_abcdefghijklmnopqrstuvwxyz0123456789AB here';
    expect(file({ title: 'Connect the GitHub account', section: 'Accounts', words: secret })).toMatchObject({ ok: false, why: expect.stringMatching(/secret.*keep/) });
    expect(backlog()).not.toContain('ghp_');
    expect(file({ title: 'Connect the GitHub account', section: 'Accounts', words: secret, keepSensitive: true }).ok).toBe(true);
    expect(backlog()).toContain(secret);
  });

  it('refuses a missing section unless told to add it, and empty words; writes nothing when it refuses', () => {
    expect(file({ title: 'Send invoices by email', section: 'Billing' })).toMatchObject({ ok: false, why: expect.stringMatching(/no section "Billing" \(it has "Reports", "Accounts"/) });
    expect(file({ title: 'Send invoices by email', section: 'Reports', words: '  \n' })).toMatchObject({ ok: false, why: expect.stringMatching(/empty/) });
    expect(file({ title: 'Send invoices by email', section: '## Billing', newSection: true })).toMatchObject({ ok: false, why: expect.stringMatching(/without the `## `/) });
    expect(backlog()).toBe(BACKLOG);
    expect(file({ title: 'Send invoices by email', section: 'Billing', newSection: true }).ok).toBe(true);
    expect(sectionsOf(backlog()).map((s) => s.name)).toEqual(['Reports', 'Accounts', 'Billing']);
  });

  it('files a title with code formatting, and a title a done entry already used (found by the PR review)', () => {
    expect(file({ title: 'Rename the user_id column', section: 'Accounts' })).toMatchObject({ ok: true, committed: true });
    expect(matchItem('Rename the user_id column', parseEntries(backlog())).target?.title).toBe('Rename the userid column');
    expect(file({ title: 'Print a report header', section: 'Reports', words: 'It broke again.' })).toMatchObject({ ok: true, committed: true });
    const both = parseEntries(backlog()).filter((e) => e.title === 'Print a report header');
    expect(both.map((e) => e.done)).toEqual([true, false]);
  });

  it('files a bug as an open ### entry in BUGS.md, which the end-of-build check counts as filed', () => {
    const before = backlog();
    expect(file({ kind: 'bug', title: 'Login fails on Safari browsers', section: 'Accounts', newSection: true })).toMatchObject({ ok: true, file: '.planning/BUGS.md' });
    const bugs = readFileSync(join(dir, '.planning', 'BUGS.md'), 'utf8');
    expect(bugs.startsWith('# Bugs\n\n## Accounts\n\n### Login fails on Safari browsers\n')).toBe(true);
    const r = checkFiled({ message: 'Known limits:\n- Safari login is not handled yet.', before: `${before}\n`, after: `${before}\n${bugs}`, targetTitle: 'Export reports as CSV files' });
    expect(r.ok).toBe(true);
    // A bug with the same title as an open backlog item is a repeat.
    expect(file({ kind: 'bug', title: 'Export reports as CSV files', section: 'Accounts' }).ok).toBe(false);
  });
});

describe("adding the person's words to an open entry", () => {
  it('quotes and dates them at the end of that entry, changes nothing else, and commits', () => {
    const r = appendWords(dir, { title: 'export reports as csv files', words: 'Also as Excel.\n## not a heading', date: DATE });
    expect(r).toMatchObject({ ok: true, file: '.planning/BACKLOG.md', title: 'Export reports as CSV files', committed: true });
    const md = backlog();
    expect(md).toContain(`### Export reports as CSV files\nUsers want CSV.\n\nAdded ${DATE} with /sig:add, in the person's words:\n\n> Also as Excel.\n> ## not a heading\n\n### ~~Print a report header~~`);
    expect(parseEntries(md).map((e) => e.heading)).toEqual(parseEntries(BACKLOG).map((e) => e.heading));
    expect(git('status', '--porcelain').stdout).toBe('');
  });
  it('refuses a done entry, an unknown title and secrets', () => {
    expect(appendWords(dir, { title: 'Print a report header', words: 'w', date: DATE })).toMatchObject({ ok: false, why: expect.stringMatching(/no open entry/) });
    expect(appendWords(dir, { title: 'Nothing like this exists', words: 'w', date: DATE }).ok).toBe(false);
    expect(appendWords(dir, { title: 'Export reports as CSV files', words: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789AB', date: DATE }).ok).toBe(false);
    expect(backlog()).toBe(BACKLOG);
  });
  it('puts the words before a deeper sub-heading of the entry, not inside it (found by review)', () => {
    writeFileSync(join(dir, '.planning', 'BACKLOG.md'), BACKLOG.replace('Users want CSV.', 'Users want CSV.\n\n#### Notes\nmore'));
    expect(appendWords(dir, { title: 'Export reports as CSV files', words: 'Also Excel.', date: DATE }).ok).toBe(true);
    expect(backlog()).toContain(`Users want CSV.\n\nAdded ${DATE} with /sig:add, in the person's words:\n\n> Also Excel.\n\n#### Notes\nmore`);
  });

  it('puts the words above the divider of a classic-shape bug', () => {
    const flat = '# Bugs\n\n## Sidebar times do not update\n\n**Status:** needs-triage\n\nDetails.\n\n---\n\n## Another bug in the list\n\nMore.\n';
    writeFileSync(join(dir, '.planning', 'BUGS.md'), flat);
    expect(appendWords(dir, { title: 'Sidebar times do not update', words: 'Seen again.', date: DATE }).ok).toBe(true);
    expect(readFileSync(join(dir, '.planning', 'BUGS.md'), 'utf8')).toBe(flat.replace('Details.\n\n---', `Details.\n\nAdded ${DATE} with /sig:add, in the person's words:\n\n> Seen again.\n\n---`));
  });
});

describe('a BUGS.md in the classic shape (each bug its own ## heading)', () => {
  const FLAT = '# Bugs\n\n## Snapshot load uses strict validation\n\n**Status:** fixed in PR #160\n\nDetails.\n\n---\n\n## Sidebar times do not update\n\n**Status:** needs-triage\n\nDetails.\n';
  beforeEach(() => writeFileSync(join(dir, '.planning', 'BUGS.md'), FLAT));
  it('adds the new bug in that shape at the end, with no section, and leaves the others as they were', () => {
    expect(flatBugs(FLAT)).toBe(true);
    expect(file({ kind: 'bug', title: 'Export button does nothing on Safari', words: 'Click it, nothing.' })).toMatchObject({ ok: true, committed: true });
    const md = readFileSync(join(dir, '.planning', 'BUGS.md'), 'utf8');
    expect(md).toBe(`${FLAT}\n## Export button does nothing on Safari\n\n**Status:** needs-triage\n\nFiled ${DATE} with /sig:add, in the person's words:\n\n> Click it, nothing.\n\n---\n`);
    expect(parseEntries(md).filter((e) => e.level === 2).map((e) => e.title)).toEqual(['Snapshot load uses strict validation', 'Sidebar times do not update', 'Export button does nothing on Safari']);
  });
  it('is not mistaken for a sectioned file whose bugs are all gone (found by review)', () => {
    expect(flatBugs('# Bugs\n\n## Payments\n\n## Accounts\n')).toBe(false);
  });

  it('counts a bug filed this way as filed for the end-of-build check (found by review)', () => {
    const before = `${BACKLOG}\n${FLAT}`;
    expect(file({ kind: 'bug', title: 'Timer drifts while asleep', words: 'It drifts.' }).ok).toBe(true);
    const after = `${BACKLOG}\n${readFileSync(join(dir, '.planning', 'BUGS.md'), 'utf8')}`;
    expect(checkFiled({ message: 'Known limits:\n- the timer drifts on sleep', before, after, targetTitle: 'Export reports as CSV files' }).ok).toBe(true);
  });

  it('counts its ## bugs as open entries for repeats', () => {
    expect(file({ kind: 'bug', title: 'Sidebar times do not update' })).toMatchObject({ ok: false, why: expect.stringMatching(/already open .*BUGS\.md/) });
    expect(file({ kind: 'bug', title: 'Sidebar times never update at all' })).toMatchObject({ ok: false, why: expect.stringMatching(/look close/) });
  });
});

describe('the script', () => {
  const run = (args, input = '') => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, input, encoding: 'utf8', env: { ...process.env, ...gitEnv(dir) } });
  it('lists sections with their open items, and files the words from stdin verbatim', () => {
    expect(run(['sections']).stdout).toContain('## Reports  (1 open, 1 done)\n- Export reports as CSV files\n## Accounts  (1 open, 0 done)\n');
    const r = run(['add', '--title', 'Email a weekly report summary', '--section', 'Reports'], 'Monday $HOME `x` "quoted"\n');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/filed "Email a weekly report summary" in \.planning\/BACKLOG\.md, line \d+, under "Reports", and committed\. It is not sized yet/);
    expect(backlog()).toContain('> Monday $HOME `x` "quoted"\n');
  });
  it('takes the title and section on stdin, so the shell expands nothing in them (found by the PR review)', () => {
    const input = 'Title: Handle the `--force` flag and $(whoami) "quoted"\nSection: Reports\n\nWords with `ticks` and $(id).\n\nSecond paragraph.\n';
    expect(parseInput(input)).toEqual({ title: 'Handle the `--force` flag and $(whoami) "quoted"', section: 'Reports', words: 'Words with `ticks` and $(id).\n\nSecond paragraph.\n' });
    expect(parseInput('Title: x\nwords straight away').error).toMatch(/line 2/);
    const r = run(['add'], input);
    expect(r.status).toBe(0);
    expect(backlog()).toContain('### Handle the `--force` flag and $(whoami) "quoted"\n');
    expect(backlog()).toContain('> Words with `ticks` and $(id).\n>\n> Second paragraph.\n');
    // The page tells the agent to pass them inside the quoted block, never as arguments.
    const page = readFileSync(join(ROOT, 'plugin', 'commands', 'add.md'), 'utf8');
    expect(page).toMatch(/add <<'SIGNAL_END_OF_WORDS'\nTitle: <title>\nSection: <section>\n\n/);
    expect(page).not.toMatch(/--title|--section/);
  });

  it('lists a classic-shape BUGS.md as its bugs, not as sections', () => {
    writeFileSync(join(dir, '.planning', 'BUGS.md'), '# Bugs\n\n## Sidebar times do not update\n\nDetails.\n');
    expect(run(['sections', '--bug']).stdout).toMatch(/each bug as its own `## ` heading.*leave|give a title and no section[\s\S]*- Sidebar times do not update\n/);
    const r = run(['add', '--bug'], 'Title: Export button does nothing on Safari\n\nClick it.\n');
    expect(r.stdout).toMatch(/filed "Export button does nothing on Safari" in \.planning\/BUGS\.md, line \d+, and committed\./);
  });

  it('says no and exits 1 when it refuses, and says the mode', () => {
    const r = run(['add', '--title', 'CSV', '--section', 'Reports'], 'w');
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^Signal: Not filed: the title is too short/);
    expect(run(['mode']).stdout).toMatch(/^Signal: mode backlog/);
  });
});
