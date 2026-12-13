// `/sig:checkpoint` (plugin/tools/lib/checkpoint.js): a session saves its place, the next one is shown it
// with what has happened to the branch since. Real git repositories, and a real bare remote for merges.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { clear, FIELDS, MAX_FIELD_CHARS, parseFields, readAll, save, showText, sinceSaved } from '../plugin/tools/lib/checkpoint.js';
import { gitEnv } from '../plugin/tools/lib/git-env.js';

const PLUGIN = join(import.meta.dirname, '..', 'plugin');
const CLI = join(PLUGIN, 'tools', 'lib', 'checkpoint.js');
const NOTE = `Decided: CSV, not Excel: everyone can open it.
Approved: "yes, go ahead" to the export.
Not approved: merging, releasing.
Done: the export.
Untested:
- a file over 10 MB
- Windows line endings
Open questions: none
Next step: write the test for an empty report.
`;

let tmp;
let dir;
const run = (cwd, ...a) => {
  const r = spawnSync('git', a, { cwd, env: gitEnv(cwd), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const git = (...a) => run(dir, ...a);
const commit = (file, text = `${file}\n`) => {
  writeFileSync(join(dir, file), text);
  git('add', '-A');
  git('commit', '-q', '-m', `Add ${file}`);
};
const identity = (cwd) => {
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.invalid'], ['commit.gpgsign', 'false']]) run(cwd, 'config', k, v);
};
const hook = (name, { event = {}, env = {} } = {}) =>
  spawnSync(process.execPath, [join(PLUGIN, 'hooks', name)], { cwd: tmp, input: JSON.stringify({ cwd: dir, ...event }), encoding: 'utf8', env: { ...process.env, SIGNAL_SPRINT: '', ...env } });
const since = () => sinceSaved(dir, readAll(dir)[0]).join('\n');

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'sig-checkpoint-')));
  run(tmp, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
  run(tmp, 'clone', '-q', join(tmp, 'remote.git'), 'work');
  dir = join(tmp, 'work');
  identity(dir);
  git('switch', '-q', '-c', 'main');
  commit('a.txt');
  git('push', '-q', '-u', 'origin', 'main');
  git('switch', '-q', '-c', 'feature');
  commit('csv.js');
});
afterEach(async () => {
  await new Promise((r) => setImmediate(r));
  rmSync(tmp, { recursive: true, force: true });
});

describe('the fields', () => {
  it('reads every field, over more than one line, bold labels too', () => {
    const { fields, problems } = parseFields(NOTE.replace('Done:', '**Done:**'));
    expect(problems).toEqual([]);
    expect(Object.keys(fields)).toEqual(FIELDS);
    expect(fields.Untested).toBe('- a file over 10 MB\n- Windows line endings');
    expect(fields['Not approved']).toBe('merging, releasing.');
    expect(fields.Done).toBe('the export.');
  });

  it('refuses a missing, blank, repeated or overlong field, and text that belongs to none', () => {
    const problems = (t) => parseFields(t).problems.join('\n');
    expect(problems(NOTE.replace(/^Done:.*\n/m, ''))).toMatch(/"Done:" is missing/);
    for (const blank of ['', ' …', ' TBD', ' -', ' <none yet>'.replace('none yet', '')]) expect(problems(NOTE.replace(/^Done:.*$/m, `Done:${blank}`)), blank).toMatch(/"Done:" is blank; write "none"/);
    expect(problems(NOTE.replace(/^Next step:.*$/m, 'Next step: none'))).toMatch(/say what the next session should do/);
    expect(problems(`${NOTE}Done: more\n`)).toMatch(/"Done:" is there twice/);
    expect(problems(`Hello.\n${NOTE}`)).toMatch(/text before the first field would be lost: "Hello\."/);
    expect(problems(NOTE.replace('the export.', 'x'.repeat(MAX_FIELD_CHARS)))).toMatch(/shorten them/);
  });

  it('saves nothing when a field is refused', () => {
    expect(save(dir, 'Done: it')).toMatchObject({ ok: false });
    expect(readAll(dir)).toEqual([]);
  });

  it('refuses what looks like a secret, without repeating it, until told to keep it', () => {
    const secret = `ghp_${'a1B2'.repeat(10)}`;
    const r = save(dir, NOTE.replace('the export.', secret));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/looks like a secret: github-token "ghp_a1…"/);
    expect(r.text).not.toContain(secret);
    expect(readAll(dir)).toEqual([]);
    expect(save(dir, NOTE.replace('the export.', secret), { keepSensitive: true }).ok).toBe(true);
  });
});

describe('saving', () => {
  it('needs only git, changes nothing in the work tree, and says what is uncommitted and not pushed', () => {
    writeFileSync(join(dir, 'half done.txt'), 'x');
    const before = git('status', '--porcelain');
    const r = save(dir, NOTE);
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/Branch: feature\n- Last commit: [0-9a-f]{7} Add csv\.js\n- Not pushed: the branch has no copy on the remote\n- Uncommitted: "half done\.txt"/);
    expect(git('status', '--porcelain')).toBe(before);
    expect(existsSync(join(dir, '.planning'))).toBe(false);
    expect(spawnSync('git', ['clean', '-fdx'], { cwd: dir }).status).toBe(0);
    expect(readAll(dir)).toHaveLength(1);
  });

  it('counts commits not pushed, and says when all are', () => {
    git('push', '-q', '-u', 'origin', 'feature');
    expect(save(dir, NOTE).text).toMatch(/- Pushed\n- Nothing uncommitted/);
    commit('more.js');
    expect(save(dir, NOTE).text).toMatch(/- 1 commit not pushed/);
  });

  it('keeps the one it replaces', () => {
    save(dir, NOTE);
    const r = save(dir, NOTE.replace('Done: the export.', 'Done: the export and its test.'));
    const kept = r.text.match(/kept at (.*)/)[1];
    expect(JSON.parse(readFileSync(kept, 'utf8')).fields.Done).toBe('the export.');
    expect(readAll(dir).map((c) => c.fields.Done)).toEqual(['the export and its test.']);
  });

  it('says so outside a git repository, and works before the first commit and on a detached HEAD', () => {
    const plain = join(tmp, 'plain');
    mkdirSync(plain);
    expect(save(plain, NOTE).text).toMatch(/not in a git repository/);
    run(plain, 'init', '-q');
    expect(save(plain, NOTE).text).toMatch(/No commit yet/);
    expect(showText(plain)).toMatch(/Next step: write the test/);
    git('switch', '-q', '--detach');
    expect(save(dir, NOTE).text).toMatch(/saved for detached HEAD/);
    expect(since()).toMatch(/No commit was added/);
  });

  it('is seen from a worktree and a subfolder', () => {
    save(dir, NOTE);
    git('worktree', 'add', '-q', join(tmp, 'wt'), 'main');
    expect(showText(join(tmp, 'wt'))).toMatch(/You are on main, not on feature/);
  });
});

describe('what has happened since', () => {
  const mergeOnRemote = (how) => {
    git('push', '-q', 'origin', 'feature');
    const other = join(tmp, 'other');
    run(tmp, 'clone', '-q', join(tmp, 'remote.git'), other);
    identity(other);
    writeFileSync(join(other, 'elsewhere.txt'), 'x'); // main has moved on its own, so nothing is a fast-forward
    run(other, 'add', '-A');
    run(other, 'commit', '-q', '-m', 'Elsewhere');
    if (how === 'merge') run(other, 'merge', '-q', '--no-ff', '-m', 'Merge', 'origin/feature');
    if (how === 'squash') (run(other, 'merge', '-q', '--squash', 'origin/feature'), run(other, 'commit', '-q', '-m', 'Squashed'));
    if (how === 'rebase') run(other, 'cherry-pick', 'main..origin/feature');
    run(other, 'push', '-q', 'origin', 'main');
  };

  for (const how of ['merge', 'squash', 'rebase'])
    it(`says the work was merged after a ${how}, once it is fetched`, () => {
      commit('second.js');
      save(dir, NOTE);
      mergeOnRemote(how);
      expect(since()).not.toMatch(/merged/);
      const shown = spawnSync(process.execPath, [CLI, 'show'], { cwd: dir, encoding: 'utf8' }); // fetches
      expect(shown.stdout).toMatch(/Its commits are on origin\/main now: that work was merged\./);
      git('switch', '-q', 'main');
      git('branch', '-q', '-D', 'feature');
      expect(since()).toMatch(/You are on main, not on feature\.[\s\S]*merged[\s\S]*The branch feature is gone\./);
    });

  it('does not call a branch with no commits of its own merged', () => {
    git('switch', '-q', '-c', 'fresh', 'main');
    save(dir, NOTE);
    expect(since()).toBe('No commit was added to the branch.');
  });

  it('names commits added, a rewritten branch, and files no longer uncommitted', () => {
    writeFileSync(join(dir, 'half.txt'), 'x');
    writeFileSync(join(dir, 'other.txt'), 'x');
    save(dir, NOTE);
    expect(since()).toMatch(/The files uncommitted then still are/);
    git('add', 'half.txt');
    git('commit', '-q', '-m', 'Finish half');
    expect(since()).toMatch(/1 commit added to the branch: [0-9a-f]+ Finish half\n1 of the 2 files uncommitted then is not uncommitted now/);
    git('reset', '-q', '--hard', 'main');
    expect(since()).toMatch(/The branch was rewritten/);
  });
});

describe('the next session', () => {
  it('is shown the checkpoint at every kind of start, then no more once it is cleared', () => {
    save(dir, NOTE);
    for (const source of ['startup', 'clear', 'compact', 'resume']) {
      const r = hook('show-checkpoint.js', { event: { hook_event_name: 'SessionStart', source } });
      expect(r.status).toBe(0);
      for (const f of FIELDS) expect(r.stdout).toContain(`\n${f}: `);
      expect(r.stdout).toMatch(/anything under "Not approved" still needs their yes/);
    }
    // The command it prints is the one that clears it.
    const command = hook('show-checkpoint.js').stdout.match(/start on the next step: (.*)/)[1];
    expect(spawnSync('sh', ['-c', command], { cwd: dir, encoding: 'utf8' }).stdout).toMatch(/checkpoint for feature cleared\. A copy is kept at/);
    expect(hook('show-checkpoint.js').stdout).toBe('');
    expect(readdirSync(join(dir, '.git', 'signal-checkpoints', 'cleared'))).toHaveLength(1);
    expect(clear(dir)).toMatchObject({ ok: false });
  });

  it('is not shown it in a sprint, outside git, or when there is none', () => {
    expect(hook('show-checkpoint.js')).toMatchObject({ status: 0, stdout: '' });
    save(dir, NOTE);
    expect(hook('show-checkpoint.js', { env: { SIGNAL_SPRINT: '1' } }).stdout).toBe('');
    expect(hook('show-checkpoint.js', { event: { cwd: tmp } })).toMatchObject({ status: 0, stdout: '' });
    writeFileSync(join(dir, '.git', 'signal-checkpoints', 'feature.json'), '{"broken');
    expect(hook('show-checkpoint.js')).toMatchObject({ status: 0, stdout: '' });
  });

  it('sees the current branch first and a line for each other', () => {
    save(dir, NOTE);
    git('switch', '-q', 'main');
    save(dir, NOTE.replace('write the test for an empty report', 'tidy up'));
    git('switch', '-q', 'feature');
    const text = showText(dir);
    expect(text).toMatch(/Saved [^\n]* on branch feature\./);
    expect(text).toMatch(/1 other checkpoint waiting:\n- main, [^\n]*: tidy up\./);
    expect(showText(dir, { branch: 'main' })).toMatch(/on branch main\./);
  });

  it('fits in what Claude Code shows of a hook, at its longest', () => {
    for (let i = 0; i < 40; i++) writeFileSync(join(dir, `${'long-name-'.repeat(20)}${i}.txt`), 'x');
    const room = MAX_FIELD_CHARS - NOTE.length;
    expect(save(dir, NOTE.replace('the export.', 'x'.repeat(room))).ok).toBe(true);
    expect(showText(dir).length).toBeLessThan(10000);
  });

  it('quotes a branch name a shell would act on', () => {
    git('switch', '-q', '-c', "it's-$(touch${IFS}pwned)");
    save(dir, NOTE);
    const command = showText(dir).match(/start on the next step: (.*)/)[1];
    expect(spawnSync('sh', ['-c', command], { cwd: dir, encoding: 'utf8' }).stdout).toMatch(/cleared/);
    expect(existsSync(join(dir, 'pwned'))).toBe(false);
  });
});

describe('the summary of a long session', () => {
  it('is told to keep the fields, with the facts from git, in a project with .planning/', () => {
    expect(hook('keep-in-summary.js')).toMatchObject({ status: 0, stdout: '' });
    mkdirSync(join(dir, '.planning'));
    const r = hook('keep-in-summary.js', { event: { hook_event_name: 'PreCompact', trigger: 'auto' } });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(FIELDS.join(', '));
    expect(r.stdout).toMatch(/- Branch: feature\n- Last commit: [0-9a-f]{7} Add csv\.js/);
  });
});

describe('the command page', () => {
  it('saves, as written, once its blanks are filled', () => {
    const md = readFileSync(join(PLUGIN, 'commands', 'checkpoint.md'), 'utf8');
    const script = md.match(/```bash\n([\s\S]*?)```/)[1];
    const sh = (s) => spawnSync('sh', ['-c', s], { cwd: dir, encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN } });
    expect(sh(script)).toMatchObject({ status: 1 }); // the page's own "…" are blanks
    expect(sh(script.replaceAll('…', 'it costs $5 and `x`')).stdout).toMatch(/checkpoint saved for feature/);
    expect(readAll(dir)[0].fields.Done).toBe('it costs $5 and `x`');
  });
});
