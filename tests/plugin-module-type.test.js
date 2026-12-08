// The plugin's script folders declare their scripts as modules. Only `plugin/` is installed, so the repository's
// own package.json does not reach an installed copy. Without this file, Node looks further up; when a
// folder above the install has a package.json with no "type" (a home folder often does), every hook
// and script prints a MODULE_TYPELESS_PACKAGE_JSON warning, including into the end-of-build check's
// message to the agent (found running /sig:sprint from the installed 0.1.56). The files sit in the two
// script folders, not the plugin root: a package.json there starts Claude Code's automatic dependency
// install, which tests/plugin-dependency.test.js keeps off.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('the plugin script folders', () => {
  for (const dir of ['hooks', 'tools']) {
    it(`plugin/${dir}/package.json says the scripts are modules`, () => {
      const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'plugin', dir, 'package.json'), 'utf8'));
      expect(pkg.type).toBe('module');
    });
  }
});
