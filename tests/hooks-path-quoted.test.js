// Every hook command quotes the plugin folder. Unquoted, a folder with a space in its path (such as
// a checkout under "Shared Tools") splits into two words, the hook fails to start, and Claude Code
// carries on without it: the end-of-build check silently does not run (found in the sprint spike).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const hooks = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'plugin', 'hooks', 'hooks.json'), 'utf8')).hooks;
const commands = Object.values(hooks).flat().flatMap((m) => m.hooks.map((h) => h.command));

describe('hooks.json', () => {
  it('has hook commands to check', () => expect(commands.length).toBeGreaterThan(5));
  it('quotes ${CLAUDE_PLUGIN_ROOT} in every command', () => {
    expect(commands.filter((c) => !/^(?:node|bash) "\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/[\w.-]+"$/.test(c))).toEqual([]);
  });
});
