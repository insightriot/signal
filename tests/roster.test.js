// Tests for tools/lib/roster.js — the single filesystem-glob roster authority
// (M5.E3.S2.t1 / FR3+FR4). Anchors counts/lists of the plugin's commands,
// agents, and skills to disk so validate-plugin.js and the FR4 hygiene guard
// share ONE source of truth. Glob is anchored at the specific top-level dirs
// (`commands/`, `agents/`, `skills/`) — NEVER a repo-wide recursive walk — so
// the duplicate plugin tree under `.claude/worktrees/dogfood-status/` (its own
// `plugin.json` + `commands/` + `agents/`) is never double-counted.

import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { listCommands, listAgents, listSkills, roster, ROOT } from '../plugin/tools/lib/roster.js';

describe('roster — canonical filesystem-glob counts (Signal repo)', () => {
  // 23 commands since /sig:checkpoint came back; 22 since /sig:sprint; 21 since /sig:build (0.1.55); 20 as of M5.E19 (`/sig:docs-archive` landed — was 19 at M5.E16.S6 when
  // `/sig:update` landed, 18 at M5.E6.T8,
  // since M5.E3.S2.t6, when `/sig:docs-index` landed). The count tracks disk: because
  // validate-plugin sources its command list from this same glob, a new command
  // needs no validator edit; only this assertion follows the roster up.
  it('returns 23 commands from commands/*.md', () => {
    expect(listCommands(ROOT).length).toBe(23);
  });

  it('returns 26 agents from agents/**/*.md', () => {
    expect(listAgents(ROOT).length).toBe(26);
  });

  it('returns 21 skills from skills/**/SKILL.md', () => {
    expect(listSkills(ROOT).length).toBe(21);
  });

  it('roster() aggregates the counts + lists', () => {
    const r = roster(ROOT);
    expect(r.counts).toEqual({ commands: 23, agents: 26, skills: 21 });
    expect(r.commands.length).toBe(23);
    expect(r.agents.length).toBe(26);
    expect(r.skills.length).toBe(21);
  });

  it('lists are sorted, POSIX-relative, and shaped as expected', () => {
    const cmds = listCommands(ROOT);
    expect(cmds).toContain('commands/calibrate.md');
    expect(cmds).toContain('commands/docs-index.md'); // the new /sig:docs-index command
    expect([...cmds].sort()).toEqual(cmds); // already sorted
    expect(listAgents(ROOT)).toContain('agents/scanners/stack-scanner.md');
    expect(listSkills(ROOT).every((p) => p.endsWith('/SKILL.md'))).toBe(true);
  });
});

describe('roster — relative baseDir (B18: path-relativize, not slice)', () => {
  // B18: `full.slice(baseDir.length + 1)` corrupts keys when baseDir is relative —
  // `join('.', 'agents')` normalizes the `./` away, so slicing `baseDir.length + 1`
  // (= 2) chops the first two real path chars ('ag'). A relative baseDir is reachable
  // via /sig:docs-index + /sig:ship. `relative(baseDir, full)` is the correct primitive.
  let tmp;
  let origCwd;
  afterEach(async () => {
    if (origCwd) {
      process.chdir(origCwd);
      origCwd = undefined;
    }
    if (tmp) {
      await rm(tmp, { recursive: true, force: true });
      tmp = undefined;
    }
  });

  it("baseDir='.' yields correctly-rooted paths (agents/…, skills/…), not chopped keys", async () => {
    tmp = await mkdtemp(join(tmpdir(), 'roster-dot-'));
    await mkdir(join(tmp, 'commands'), { recursive: true });
    await writeFile(join(tmp, 'commands', 'only.md'), '# only\n', 'utf-8');
    await mkdir(join(tmp, 'agents', 'scanners'), { recursive: true });
    await writeFile(join(tmp, 'agents', 'scanners', 'a.md'), '# a\n', 'utf-8');
    await mkdir(join(tmp, 'skills', 'define', 's'), { recursive: true });
    await writeFile(join(tmp, 'skills', 'define', 's', 'SKILL.md'), '# s\n', 'utf-8');

    origCwd = process.cwd();
    process.chdir(tmp);

    const r = roster('.');
    // Counts are unaffected by the slice bug — but the PATHS are corrupted.
    expect(r.counts).toEqual({ commands: 1, agents: 1, skills: 1 });
    expect(r.agents).toEqual(['agents/scanners/a.md']); // NOT 'ents/scanners/a.md'
    expect(r.skills).toEqual(['skills/define/s/SKILL.md']); // NOT 'ills/define/s/SKILL.md'
    expect(r.agents.every((p) => p.startsWith('agents/'))).toBe(true);
    expect(r.skills.every((p) => p.startsWith('skills/'))).toBe(true);
  });
});

describe('roster — anchored, does NOT recurse into unrelated trees', () => {
  let tmp;
  afterEach(async () => {
    if (tmp) {
      await rm(tmp, { recursive: true, force: true });
      tmp = undefined;
    }
  });

  it('counts only the anchored top-level dirs (a nested .claude/ plugin tree is ignored)', async () => {
    tmp = await mkdtemp(join(tmpdir(), 'roster-'));
    // Real roster: 1 command, 1 agent, 1 skill.
    await mkdir(join(tmp, 'commands'), { recursive: true });
    await writeFile(join(tmp, 'commands', 'only.md'), '# only\n', 'utf-8');
    await mkdir(join(tmp, 'agents', 'scanners'), { recursive: true });
    await writeFile(join(tmp, 'agents', 'scanners', 'a.md'), '# a\n', 'utf-8');
    await mkdir(join(tmp, 'skills', 'define', 's'), { recursive: true });
    await writeFile(join(tmp, 'skills', 'define', 's', 'SKILL.md'), '# s\n', 'utf-8');
    // A duplicate plugin tree nested elsewhere — must NOT be counted.
    await mkdir(join(tmp, '.claude', 'worktrees', 'dup', 'commands'), { recursive: true });
    await writeFile(join(tmp, '.claude', 'worktrees', 'dup', 'commands', 'ghost.md'), '# ghost\n', 'utf-8');
    await mkdir(join(tmp, '.claude', 'worktrees', 'dup', 'agents'), { recursive: true });
    await writeFile(join(tmp, '.claude', 'worktrees', 'dup', 'agents', 'ghost.md'), '# ghost\n', 'utf-8');

    const r = roster(tmp);
    expect(r.counts).toEqual({ commands: 1, agents: 1, skills: 1 });
  });
});
