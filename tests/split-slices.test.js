// A size too big for one session is split into slices: the item becomes slice 1, and each later slice
// is its own open item with a `Slice of:` line. `start-build.js --split` and the end-of-build check both
// name any check of the picked size that is in no slice. The fixture has one lost on purpose.
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { strike } from '../plugin/tools/lib/confirm-built.js';
import { gitEnv } from '../plugin/tools/lib/git-env.js';
import { BUGS_MARK, checkFiled, matchItem, parseEntries, relevantItems, renderBeforeBuild, shapeOf, shownItems, splitState } from '../plugin/tools/lib/open-items.js';
import { chooseItems } from '../plugin/tools/lib/sprint.js';

const HOOKS = join(import.meta.dirname, '..', 'plugin', 'hooks');
const LOST = readFileSync(join(import.meta.dirname, 'fixtures', 'split', '.planning', 'BACKLOG.md'), 'utf8');
const T = 'Planner: water reminders';
const LATER = ['Snooze a water reminder until tomorrow', 'Quiet hours for water reminders'];
const QUIET = 'No reminder is sent between 21:00 and 07:00. `tests/quiet.test.js`';
const FULL = `${LOST}\nChecks:\n- ${QUIET}\n`;
const swap = (md, a, b) => {
  expect(md).toContain(a);
  return md.replace(a, () => b);
};
const entry = (md, title = T) => parseEntries(md).map((e) => ({ ...e, file: 'BACKLOG.md' })).find((e) => e.title === title);
const before = (md, title = T) => renderBeforeBuild(entry(md, title), relevantItems(entry(md, title), parseEntries(md), []));

describe('the split check', () => {
  it('names a check that is in no slice, reading "all of *As asked*, plus:" as that size\'s checks too', () => {
    expect(splitState(LOST, T)).toMatchObject({ split: true, size: 'Deeper', total: 4, later: LATER, missing: [QUIET], problems: [] });
    // One that comes only through the other size's list is found missing too.
    const dry = 'A dry bed gets one reminder a day. `tests/remind.test.js`';
    const noDry = swap(FULL, `Picked: Deeper\nFiles: \`src/remind.js\`, \`tests/remind.test.js\`\nChecks:\n- ${dry}\n`, 'Picked: Deeper\nFiles: `src/remind.js`, `tests/remind.test.js`\nChecks:\n');
    expect(splitState(noDry, T).missing).toEqual([dry]);
  });

  it('passes a complete split', () => {
    expect(splitState(FULL, T)).toMatchObject({ split: true, total: 4, missing: [], problems: [] });
  });

  it('is not fooled by a new test file name, wrapping or a ticked box, and is by a changed check', () => {
    const kept = swap(FULL, '- A snoozed bed stays quiet until tomorrow. `tests/snooze.test.js`\n\n### Quiet', '- [x] A snoozed bed stays quiet\n  until tomorrow (`src/snooze.spec.js`).\n\n### Quiet');
    expect(splitState(kept, T).missing).toEqual([]);
    const weaker = swap(FULL, 'until tomorrow. `tests/snooze.test.js`\n\n### Quiet', 'until tomorrow, usually. `tests/snooze.test.js`\n\n### Quiet');
    expect(splitState(weaker, T).missing).toEqual(['A snoozed bed stays quiet until tomorrow. `tests/snooze.test.js`']);
  });

  it('reads every check of a size when one wraps over two lines', () => {
    const wrapped = swap(LOST, '  - A snoozed bed stays quiet until tomorrow. `tests/snooze.test.js`\n', '  - A snoozed bed stays quiet\n    until tomorrow. `tests/snooze.test.js`\n');
    expect(splitState(wrapped, T)).toMatchObject({ total: 4, missing: [QUIET] });
  });

  it('reads titles, tags and checks in the other ways an agent writes them', () => {
    // A check that opens with "Files:" does not end the list, and a bold tag is still the tag.
    const files = swap(FULL, `  - ${QUIET}\n  Slices:`, `  - Files: every export opens.\n  - ${QUIET}\n  Slices:`).replace('· slice 1 of 3', '· **slice 1 of 3**');
    expect(splitState(files, T)).toMatchObject({ total: 5, missing: ['Files: every export opens.'], problems: [] });
    // A title that ends in a quoted word, and a quoted title in the marker.
    for (const [title, marker] of [['Fix the "Run again" button in "Reports"', 'Fix the "Run again" button in "Reports"'], [T, `"${T}"`]]) {
      const md = FULL.replaceAll(`Slice of: ${T}`, () => `Slice of: ${marker}`).replace(`### ${T}`, () => `### ${title}`);
      expect(splitState(md, title)).toMatchObject({ later: LATER, missing: [] });
    }
    // Sizes and checks written with no indent under them.
    const flat = FULL.split('Picked: Deeper')[0].replace(/^ {2}/gm, '') + 'Picked: Deeper' + FULL.split('Picked: Deeper')[1];
    expect(splitState(flat, T)).toMatchObject({ total: 4, missing: [], problems: [] });
  });

  it('two checks that differ only in their test file are two checks', () => {
    const two = swap(FULL, `  - ${QUIET}\n  Slices:`, `  - ${QUIET}\n  - Works offline. \`tests/a.test.js\`\n  - Works offline. \`tests/b.test.js\`\n  Slices:`) + '- Works offline. `tests/a.test.js`\n';
    expect(splitState(two, T).missing).toEqual(['Works offline. `tests/b.test.js`']);
    // A check that is only a file name is compared by that name.
    const bare = swap(FULL, `  - ${QUIET}\n  Slices:`, `  - ${QUIET}\n  - \`tests/a.test.js\`\n  Slices:`);
    expect(splitState(bare, T).missing).toEqual(['`tests/a.test.js`']);
  });

  it('says so when it cannot read the picked size\'s checks, instead of passing', () => {
    const inline = swap(FULL, 'Checks: all of *As asked*, plus:\n', 'Checks: everything above, plus:\n');
    expect(splitState(inline, T).problems.join()).toMatch(/"everything above, plus".*write its checks out/);
    const none = swap(FULL, 'Picked: Deeper', 'Picked: Middle');
    expect(splitState(none, T).problems.join()).toMatch(/no size named "Middle"/);
  });

  it('holds the record honest: slice 1 is tagged, and a later slice is unsized, open and has its own title', () => {
    expect(splitState(swap(FULL, ' · slice 1 of 3', ''), T).problems.join()).toMatch(/add ` · slice 1 of 3` to the end of its heading/);
    const sized = swap(FULL, 'Nobody is woken up by a dry bed.\n', 'Nobody is woken up by a dry bed.\n\nPicked: Deeper\nFiles: `src/quiet.js`\n');
    expect(splitState(sized, T).problems.join()).toMatch(/"Quiet hours for water reminders" has a `Picked:` or `Files:` line/);
    // Once it has been sized with the person, those lines belong there.
    const later = swap(FULL, 'Nobody is woken up by a dry bed.\n', 'Nobody is woken up by a dry bed.\n\nSizes:\n- As asked: it.\n\nPicked: As asked\nFiles: `src/quiet.js`\n');
    expect(splitState(later, T)).toMatchObject({ missing: [], problems: [] });
    expect(splitState(swap(FULL, '### Quiet hours for water reminders', `### ${T} · slice 3 of 3`), T).problems.join()).toMatch(/same title/);
    expect(splitState(swap(FULL, '### Quiet hours for water reminders', '### Reminders are done by nightfall'), T).problems.join()).toMatch(/reads as finished/);
  });

  it('an item that was not split is not checked', () => {
    const whole = swap(swap(FULL.split('### Snooze')[0], ' · slice 1 of 3', ''), /  Slices:\n(?: {2}- .*\n)+/.exec(FULL)[0], '');
    expect(splitState(whole, T)).toMatchObject({ split: false });
    expect(splitState(`## A\n\n### ${T}\nPicked: As asked\nFiles: \`a.js\`\nChecks:\n- one\n`, T)).toMatchObject({ split: false });
    expect(splitState(FULL, LATER[0])).toMatchObject({ split: false });
  });
});

describe('what the agent is told', () => {
  it('asks for slices while sizing, by what works and not by layer, and names the command for after the pick', () => {
    const unsized = `## A\n\n### ${T}\nSend one.\n`;
    expect(before(unsized)).toMatch(/too big to finish in one session says so and adds a `Slices:` line/);
    expect(before(unsized)).toMatch(/thinnest version that works end to end/);
    expect(before(unsized)).toMatch(/[Nn]ever .*by layer/);
    const cmd = /start-build\.js" --split 'Planner: water reminders'/;
    expect(before(unsized)).toMatch(cmd);
    expect(before(`${unsized}Sizes:\n- As asked: it.\n`)).toMatch(cmd);
  });

  it('an item already shaped to fit one session gets the same opening text as before, to the letter', () => {
    const md = `## A\n\n### ${T}\nPicked: As asked\nFiles: \`a.js\`\nChecks:\n- one\n`;
    expect(before(md).split('\n')[0]).toBe(
      `Signal: "${T}" is shaped (size picked: As asked). It expects to touch \`a.js\`, and lists 1 check. ` +
        'Write each check as a test before the code, and name its test file in the check. A file outside that list is allowed, but your final message must give it a line saying why. ' +
        'The build stays inside it: a new idea is filed as an open item, not built.',
    );
    expect(before(md)).not.toMatch(/slice|--split/i);
  });

  it('later slices take one line each beside any item, and are not problems to answer', () => {
    const out = before(`${FULL}\n### Planner: plant list per bed\nList them.\n`);
    expect(out).toMatch(/Later slices.*no line needed.*"Snooze a water reminder until tomorrow" \(line \d+\), "Quiet hours for water reminders" \(line \d+\)/);
    expect(out).not.toMatch(/stays quiet until tomorrow/);
    expect(out).toMatch(/#### Planner: plant list per bed/);
    const e = parseEntries(FULL);
    expect(shownItems(relevantItems(entry(FULL), e, [])).map((i) => i.lead)).toEqual(LATER);
  });

  it('a later slice is sized like any unsized item, and told to keep its checks', () => {
    expect(matchItem(LATER[0], parseEntries(FULL)).target.title).toBe(LATER[0]);
    expect(shapeOf(entry(FULL, LATER[0]).body)).toMatchObject({ files: [], drafted: false, picked: null });
    const out = before(FULL, LATER[0]);
    expect(out).toMatch(/^Signal: "Snooze a water reminder until tomorrow" is not shaped yet\..*\n- Under a `Sizes:` line/);
    expect(out).toMatch(/every size keeps the `Checks:` it already lists/);
  });
});

describe('the rest of Signal reads the slices right', () => {
  it('a sprint takes slice 1 and skips the later slices, named or not', () => {
    expect(chooseItems(FULL, []).items.map((e) => e.title)).toEqual([T]);
    const named = chooseItems(FULL, [T, LATER[0]]);
    expect(named.items.map((e) => e.title)).toEqual([T]);
    expect(named.skipped.join()).toMatch(/Snooze a water reminder until tomorrow.*not sized yet/);
  });

  it('crossed off, the heading still says only slice 1 is done, and the later slices stay open', () => {
    const done = strike(FULL, [entry(FULL)], () => '2026-12-23');
    expect(done).toContain(`### ~~${T} · slice 1 of 3~~ · **DONE — 2026-12-23**`);
    expect(parseEntries(done).filter((e) => e.item).map((e) => [e.title, e.done])).toEqual([[T, true], [LATER[0], false], [LATER[1], false]]);
  });

  it('filing the slices does not count as filing a limit the final message names', () => {
    const was = FULL.split('### Snooze')[0];
    const limit = { message: 'Known limit: reminders stop when the sensor is offline.', targetTitle: T };
    expect(checkFiled({ ...limit, before: was + BUGS_MARK, after: FULL + BUGS_MARK }).ok).toBe(false);
    expect(checkFiled({ ...limit, before: was + BUGS_MARK, after: `${FULL}\n### Reminders stop when offline\nx\n${BUGS_MARK}` }).ok).toBe(true);
  });
});

describe('in a project', () => {
  let root;
  let session;
  const file = () => join(root, '.planning', 'BACKLOG.md');
  const git = (...a) => spawnSync('git', a, { cwd: root, env: gitEnv(root), encoding: 'utf8' });
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const start = (...args) => spawnSync('node', [join(HOOKS, 'start-build.js'), ...args], { cwd: root, env: { ...gitEnv(root), CLAUDE_CODE_SESSION_ID: session }, encoding: 'utf8' });
  const stop = (message) =>
    spawnSync('node', [join(HOOKS, 'check-limits-filed.js')], { cwd: root, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'Stop', session_id: session, cwd: root, last_assistant_message: message }) });
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'split-'));
    session = randomUUID();
    put('.planning/BACKLOG.md', LOST);
    git('init', '-q', '-b', 'main');
    for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.invalid'], ['commit.gpgsign', 'false']]) git('config', k, v);
    git('add', '-A');
    git('commit', '-qm', 'init');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const build = () => {
    put('src/remind.js', 'export {};\n');
    put('tests/remind.test.js', 'export {};\n');
  };

  it('--split names the lost check and fails, passes once it is filed, and changes nothing itself', () => {
    const r = start('--split', T);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain(`- ${QUIET}`);
    expect(r.stdout).not.toMatch(/stays quiet until tomorrow/);
    writeFileSync(file(), FULL);
    const ok = start('--split', T);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/all 4 checks of "Deeper" are in a slice/);
    expect(git('status', '--porcelain').stdout).toBe(' M .planning/BACKLOG.md\n');
    // No note was left: --split is not the start of a build.
    build();
    expect(stop('Known limit: x is not handled.').status).toBe(0);
  });

  it('--split says how to file the slices when none is filed yet', () => {
    const fresh = swap(FULL.split('### Snooze')[0], ' · slice 1 of 3', '').split('\nFiles: `src/remind.js`, `tests/remind.test.js`\nChecks:\n- A dry')[0];
    writeFileSync(file(), `${fresh}\n`);
    const r = start('--split', T);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/This item becomes slice 1/);
    expect(r.stdout).toMatch(/`Slice of: Planner: water reminders`/);
    expect(r.stdout).toMatch(/no `Picked:` or `Files:`/);
  });

  it('--split says when there is nothing to split, no pick, or no such item', () => {
    writeFileSync(file(), `# B\n\n## S\n\n### ${T}\nPicked: As asked\nFiles: \`a.js\`\nChecks:\n- one\n\n### Export the plant list\nSizes:\n- As asked: it.\n`);
    expect(start('--split', T)).toMatchObject({ status: 0, stdout: expect.stringMatching(/nothing to split/) });
    expect(start('--split', 'Export the plant list')).toMatchObject({ status: 1, stdout: expect.stringMatching(/no size picked/) });
    expect(start('--split', 'Water the cat')).toMatchObject({ status: 1, stdout: expect.stringMatching(/no item titled/) });
  });

  it('the end-of-build check names the lost check too, and passes a complete split', () => {
    start(T);
    build();
    const r = stop('Built slice 1.');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(`- ${QUIET}`);
    expect(r.stderr).not.toMatch(/name no test file|outside the item/);
    session = randomUUID();
    writeFileSync(file(), FULL);
    start(T);
    put('src/remind.js', 'export const a = 1;\n');
    expect(stop('Built slice 1.')).toMatchObject({ status: 0, stderr: '' });
  });

  it('an item that was never split ends its build as before', () => {
    writeFileSync(file(), `# B\n\n## S\n\n### ${T}\nPicked: As asked\nFiles: \`src/remind.js\`, \`tests/remind.test.js\`\nChecks:\n- one (\`tests/remind.test.js\`)\n`);
    start(T);
    build();
    expect(stop('Built it.')).toMatchObject({ status: 0, stderr: '' });
  });

  it('/sig:build sizes a later slice: it can end its turn to ask for a pick', () => {
    writeFileSync(file(), FULL);
    git('commit', '-qam', 'full');
    expect(start(LATER[0]).stdout).toMatch(/is not shaped yet/);
    writeFileSync(file(), swap(FULL, 'to the next day.\n', 'to the next day.\n\nSizes:\n- As asked: it.\n  Files: `src/snooze.js`\n'));
    expect(stop('Which size?')).toMatchObject({ status: 0, stderr: '' });
  });

  it('when the agent strikes slice 1 itself, it is told to keep the slice tag', () => {
    writeFileSync(file(), swap(FULL, ' · slice 1 of 3', ''));
    start(T);
    build();
    writeFileSync(file(), swap(FULL, `### ${T} · slice 1 of 3`, `### ~~${T} · slice 1 of 3~~ · **DONE**`));
    expect(stop('Built slice 1.').stderr).toContain(`\`### ${T} · slice 1 of 3\``);
  });
});
