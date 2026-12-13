#!/usr/bin/env node
// `/sig:add` files new work where `/sig:build` and `/sig:sprint` will find it: an open `### <title>`
// entry in `.planning/BACKLOG.md` (or BUGS.md with --bug, OPEN-QUESTIONS.md with --question), under
// the `## ` section the agent picks, the person's words quoted verbatim, committed. The script does
// the writing and the checks, so none of them rests on the agent following wording:
//
// - it refuses a title the readers would misread (a strike mark, DONE, ` · `), one too short to be
//   found again by name, or one that repeats an open entry; a close match needs --not-a-duplicate;
// - it refuses secrets in the words unless --keep-sensitive (the person said keep);
// - the words are quoted (`> `), so no line of theirs reads as a heading, a fence or a
//   `Picked:`/`Built:`/`Stopped:` line;
// - after writing it parses the file again and checks the entry is there, open, in its section, and
//   is what `/sig:build "<title>"` will find; then it commits that one file.
//
// A project on the work store (`.planning/work/WORK.md`), or one with the old capture inbox and no
// BACKLOG.md, keeps the classic `/sig:add`: `mode` says so and `add` refuses.
//
// usage: node backlog-add.js mode
//        node backlog-add.js sections [--bug|--question]
//        node backlog-add.js append [--keep-sensitive]   (stdin: `Title: <open entry>`, a blank line, the words)
//        node backlog-add.js add [--new-section] [--bug|--question] [--not-a-duplicate] [--keep-sensitive]
//          with stdin: a `Title: <title>` line, a `Section: <section>` line, a blank line, then the
//          person's words. The title and section come in on stdin, not as arguments, so the shell
//          never expands a backtick, `$(...)` or quote in them (found by the PR review).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import { gitEnv } from './git-env.js';
import { flatBugs, matchItem, parseEntries, titleOf } from './open-items.js';
import { scrubSensitive } from './scrub.js';

const FILES = { backlog: 'BACKLOG.md', bug: 'BUGS.md', question: 'OPEN-QUESTIONS.md' };
const TOP = { backlog: '# Backlog', bug: '# Bugs', question: '# Open questions' };
const HEADING_RE = /^(#{1,6})\s+(.*\S)\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;
const norm = (s) => String(s).toLowerCase().replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim();
const words = (s) => new Set(norm(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2));

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
const readOr = (p) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return '';
  }
};

/** The project folder: the nearest one at or above `cwd` with a `.planning/` folder, else the git top level. */
export function projectRoot(cwd) {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, env: gitEnv(cwd), encoding: 'utf8' });
  if (top.status !== 0) return null;
  const gitTop = real(top.stdout.trim());
  for (let dir = real(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.planning'))) return dir;
    const rel = relative(gitTop, dir);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return gitTop;
  }
}

/**
 * Which `/sig:add` this project gets. `store`: the work store generates BACKLOG.md, so nothing may
 * write it by hand. `inbox`: an older project that captures to ISSUES-INBOX.md (or FUTURE-IDEAS.md)
 * and has no BACKLOG.md. `backlog`: everything else, including a project with no records yet.
 */
export function addMode(root) {
  const p = (f) => existsSync(join(root, '.planning', f));
  if (p(join('work', 'WORK.md'))) return 'store';
  if (p('BACKLOG.md')) return 'backlog';
  if (p('ISSUES-INBOX.md') || p('FUTURE-IDEAS.md')) return 'inbox';
  return 'backlog';
}

/** The `## ` sections of a records file, each with its open entry titles and how many are done (built counts as done). */
export function sectionsOf(md) {
  const out = [];
  for (const e of parseEntries(md)) {
    if (e.level === 2) out.push({ name: e.heading, line: e.line, open: [], done: 0 });
    else if (out.length && e.level >= 3) {
      if (e.done || e.built) out.at(-1).done += 1;
      else out.at(-1).open.push(e.title);
    }
  }
  return out;
}

// `flatBugs` lives in open-items.js, beside the parser that reads a flat BUGS.md's `## ` headings as bugs.
export { flatBugs };

/** The flat-shape bug entry, as the classic capture wrote it. */
export function flatBugText({ title, words: w, date }) {
  return `## ${title.trim()}

**Status:** needs-triage

Filed ${date} with /sig:add, in the person's words:

${quoteWords(w)}

---
`;
}

/** Why a title cannot be used, or null. Each rule keeps the readers in `open-items.js` reading it right. */
export function titleProblem(title) {
  const t = String(title ?? '').trim();
  if (!t) return 'the title is empty';
  if (/[\r\n]/.test(t)) return 'the title has a line break; it must be one line';
  if (t.length > 120) return `the title is ${t.length} characters; keep it under 120 and put the rest in the words`;
  if (t.includes('~~')) return 'the title has `~~`, which marks an entry done';
  if (/\bdone\b/i.test(t) || /\*\*(?:fixed|closed|resolved)\b/i.test(t)) return 'the title has the word "done" (or **fixed/closed/resolved), which Signal reads as a finished entry; reword it, such as "finished" or "complete"';
  if (t.includes(' · ')) return 'the title has ` · `, after which a heading holds tags, not words; use a dash';
  if (/^#/.test(t)) return 'the title starts with #';
  if (titleOf(t) !== t.replace(/[*_`]/g, '').trim()) return 'the title would be read differently from how it is written; drop the formatting';
  if (titleOf(t).length < 12 || words(t).size < 2) return 'the title is too short to find again by name: use at least 12 characters and two words of three letters or more';
  return null;
}

/**
 * Open entries with the same title, and open entries that share most of its words. A built entry is
 * finished work waiting to reach the main branch: new words for it are new work, not a repeat.
 */
export function duplicatesOf(title, entries) {
  const open = entries.filter((e) => (e.item ?? e.level >= 3) && !e.done && !e.built);
  const exact = open.filter((e) => norm(e.title) === norm(title));
  const want = words(title);
  const close = open.filter((e) => {
    if (exact.includes(e)) return false;
    const have = words(e.title);
    const shared = [...want].filter((w) => have.has(w)).length;
    return shared >= 2 && shared / Math.min(want.size, have.size) >= 0.6;
  });
  return { exact, close };
}

/** The person's words, quoted line by line, so none of them is read as structure. */
export function quoteWords(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '').split('\n');
  return lines.map((l) => (l.trim() ? `> ${l}` : '>')).join('\n');
}

/** The entry as written: heading, filed date, the words. */
export function entryText({ title, words: w, date }) {
  return `### ${title.trim()}\nFiled ${date} with /sig:add, in the person's words:\n\n${quoteWords(w)}\n`;
}

/**
 * `md` with the entry added at the end of section `section` (matched by its heading text). A missing
 * section is added at the end of the file only when `newSection`; a missing file starts with `top`.
 */
export function insertEntry(md, { section, entry, newSection = false, top = '# Backlog' }) {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  let fence = false;
  let start = -1;
  let end = lines.length;
  lines.forEach((l, i) => {
    if (FENCE_RE.test(l)) fence = !fence;
    const m = fence ? null : l.match(HEADING_RE);
    if (!m || m[1].length > 2) return;
    if (start >= 0 && end === lines.length && i > start) end = i;
    if (start < 0 && m[1].length === 2 && norm(m[2]) === norm(section)) start = i;
  });
  if (start < 0) {
    if (!newSection) return null;
    const body = md && md.trim() ? md.replace(/\s+$/, '') : top;
    return `${body}\n\n## ${section.trim()}\n\n${entry}`;
  }
  let at = end;
  while (at > start + 1 && !lines[at - 1].trim()) at -= 1;
  const before = lines.slice(0, at).join('\n');
  const after = lines.slice(end).join('\n');
  return `${before}\n\n${entry}${after.trim() ? `\n${after}` : ''}`;
}

/**
 * File one entry. Returns `{ok:true, file, line, committed, note}` or `{ok:false, why}`; writes and
 * commits only when every check passes.
 */
export function addEntry(root, { kind = 'backlog', title, section, words: w, newSection = false, notDuplicate = false, keepSensitive = false, date, commit = true }) {
  const mode = addMode(root);
  if (mode !== 'backlog') return { ok: false, why: classicWords(mode) };
  const t = String(title ?? '').trim();
  const bad = titleProblem(t);
  if (bad) return { ok: false, why: `Not filed: ${bad}.` };
  const file = join(root, '.planning', FILES[kind]);
  const md = readOr(file);
  const flat = kind === 'bug' && flatBugs(md);
  if (/^\s*#/.test(String(section ?? ''))) return { ok: false, why: 'Not filed: give the section name without the `## ` in front.' };
  if (!flat && !String(section ?? '').trim()) return { ok: false, why: 'Not filed: no section given. Run `sections` and pick the `## ` section it belongs to.' };
  if (!String(w ?? '').trim()) return { ok: false, why: "Not filed: the person's words are empty. Pass them on stdin." };
  const hits = scrubSensitive(`${t}\n${w}`).hits;
  if (hits.length && !keepSensitive)
    return {
      ok: false,
      why: `Not filed: the words look like they hold ${hits.length} secret${hits.length === 1 ? '' : 's'} (${[...new Set(hits.map((h) => h.type))].join(', ')}). Show the person each one and ask keep or remove. To keep, run again with --keep-sensitive; never remove them on the person's behalf.`,
    };
  // In a flat BUGS.md each `## ` heading is a bug, so it counts for repeats too.
  const all = Object.values(FILES).flatMap((f) =>
    parseEntries(readOr(join(root, '.planning', f)), { bugs: f === FILES.bug }).map((e) => ({ ...e, file: f })),
  );
  const dup = duplicatesOf(t, all);
  if (dup.exact.length)
    return { ok: false, why: `Not filed: it is already open as "${dup.exact[0].title}" (${dup.exact[0].file}, line ${dup.exact[0].line}). Add the person's words to that entry instead, if they say something new.` };
  if (dup.close.length && !notDuplicate)
    return {
      ok: false,
      why:
        'Not filed yet: these open entries look close:\n' +
        dup.close.map((e) => `- "${e.title}" (${e.file}, line ${e.line})\n`).join('') +
        "Ask the person whether it is one of these. If it is, add their words to that entry. If it is new, run again with --not-a-duplicate.",
    };
  const entry = flat ? flatBugText({ title: t, words: w, date }) : entryText({ title: t, words: w, date });
  const next = flat ? `${md.replace(/\s+$/, '')}\n\n${entry}` : insertEntry(md, { section, entry, newSection, top: TOP[kind] });
  if (next === null) {
    const names = sectionsOf(md).map((s) => `"${s.name}"`);
    return {
      ok: false,
      why: `Not filed: ${FILES[kind]} has no section "${section}"${names.length ? ` (it has ${names.join(', ')}; use one of those if it fits)` : ''}. If the item belongs in a new section, run again with --new-section.`,
    };
  }
  // Check what was written before keeping it: the entry is there once, open, in its section, and
  // `/sig:build "<title>"` finds it.
  const after = parseEntries(next);
  // Signal reads a title without `*`, `_` or backticks (`titleOf`), so compare what it will read.
  // A done or built entry with the same title is finished work, not this one.
  const read = titleOf(t);
  const mine = after.filter((e) => e.level === (flat ? 2 : 3) && !e.done && !e.built && e.title === read);
  if (mine.length !== 1 || (!flat && norm(mine[0].section ?? '') !== norm(section))) return { ok: false, why: 'Not filed: the entry did not read back as one open item in its section. Nothing was written.' };
  // `/sig:build` looks in both files, so the title must find this entry among both.
  const other = kind === 'backlog' ? FILES.bug : kind === 'bug' ? 'BACKLOG.md' : null;
  const findable =
    other &&
    matchItem(t, [
      ...parseEntries(next, { bugs: kind === 'bug' }).map((e) => ({ ...e, mine: true })),
      ...parseEntries(readOr(join(root, '.planning', other)), { bugs: other === FILES.bug }),
    ]).target;
  if (other && !(findable?.mine && findable.line === mine[0].line)) return { ok: false, why: `Not filed: /sig:build "${t}" would not find this entry by its title. Reword the title. Nothing was written.` };
  const keptBefore = parseEntries(md).map((e) => `${e.level} ${e.heading}`);
  const existed = flat || sectionsOf(md).some((x) => norm(x.name) === norm(section));
  const keptAfter = after.filter((e) => e !== mine[0] && (existed || e.level !== 2 || norm(e.heading) !== norm(section))).map((e) => `${e.level} ${e.heading}`);
  if (keptBefore.join('\n') !== keptAfter.join('\n')) return { ok: false, why: 'Not filed: adding it would change other entries. Nothing was written.' };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.signal-add-${process.pid}`;
  writeFileSync(tmp, next.endsWith('\n') ? next : `${next}\n`);
  renameSync(tmp, file);
  let committed = false;
  let note = '';
  if (commit) {
    const run = (...a) => spawnSync('git', a, { cwd: root, env: gitEnv(root), encoding: 'utf8' });
    run('add', '--', file);
    const c = run('commit', '-q', '-m', `${kind === 'bug' ? 'Bugs' : kind === 'question' ? 'Open questions' : 'Backlog'}: add "${t}"`, '--', file);
    committed = c.status === 0;
    if (!committed) note = `It is written but not committed: ${(c.stderr || c.stdout).trim().split('\n')[0] || 'git commit failed'}. Commit .planning/${FILES[kind]}.`;
  }
  return { ok: true, file: `.planning/${FILES[kind]}`, line: mine[0].line, committed, note };
}

/**
 * Add the person's new words to an entry that is already open (a repeat, or the same work in other
 * words), quoted and dated, at the end of that entry. Same read-back and commit as `addEntry`.
 */
export function appendWords(root, { title, words: w, date, keepSensitive = false, commit = true }) {
  const mode = addMode(root);
  if (mode !== 'backlog') return { ok: false, why: classicWords(mode) };
  if (!String(w ?? '').trim()) return { ok: false, why: "Not added: the person's words are empty." };
  const hits = scrubSensitive(w).hits;
  if (hits.length && !keepSensitive) return { ok: false, why: `Not added: the words look like they hold ${hits.length} secret${hits.length === 1 ? '' : 's'}. Show the person each one and ask keep or remove; to keep, run again with --keep-sensitive.` };
  for (const name of Object.values(FILES)) {
    const file = join(root, '.planning', name);
    const md = readOr(file);
    const target = parseEntries(md, { bugs: name === FILES.bug }).find((e) => !e.done && !e.built && e.item && norm(e.title) === norm(titleOf(String(title ?? ''))));
    if (!target) continue;
    const lines = md.replace(/\r\n?/g, '\n').split('\n');
    let fence = false;
    let end = lines.length;
    for (let i = target.line; i < lines.length; i++) {
      if (FENCE_RE.test(lines[i])) fence = !fence;
      const m = fence ? null : lines[i].match(HEADING_RE);
      // Any heading ends the entry's own text, as parseEntries reads it (found by review).
      if (m) {
        end = i;
        break;
      }
    }
    // A classic bug ends with a `---` divider; the words go above it.
    let at = end;
    while (at > target.line && (!lines[at - 1].trim() || (target.level === 2 && lines[at - 1].trim() === '---'))) at -= 1;
    const added = `Added ${date} with /sig:add, in the person's words:\n\n${quoteWords(w)}`;
    const next = [...lines.slice(0, at), '', ...added.split('\n'), ...lines.slice(at)].join('\n');
    const before = parseEntries(md).map((e) => `${e.level} ${e.heading}`).join('\n');
    const afterEntries = parseEntries(next);
    const again = afterEntries.find((e) => e.line === target.line);
    if (afterEntries.map((e) => `${e.level} ${e.heading}`).join('\n') !== before || !again?.body.includes(quoteWords(w)))
      return { ok: false, why: 'Not added: the words did not read back inside that entry. Nothing was written.' };
    const tmp = `${file}.signal-add-${process.pid}`;
    writeFileSync(tmp, next);
    renameSync(tmp, file);
    let committed = false;
    let note = '';
    if (commit) {
      const run = (...a) => spawnSync('git', a, { cwd: root, env: gitEnv(root), encoding: 'utf8' });
      run('add', '--', file);
      const c = run('commit', '-q', '-m', `${name === FILES.bug ? 'Bugs' : name === FILES.question ? 'Open questions' : 'Backlog'}: add the person's words to "${target.title}"`, '--', file);
      committed = c.status === 0;
      if (!committed) note = `It is written but not committed: ${(c.stderr || c.stdout).trim().split('\n')[0] || 'git commit failed'}.`;
    }
    return { ok: true, file: `.planning/${name}`, line: target.line, title: target.title, committed, note };
  }
  return { ok: false, why: `Not added: no open entry is titled "${title}". Use the title exactly as \`sections\` lists it.` };
}

function classicWords(mode) {
  return mode === 'store'
    ? 'This project keeps its work in the work store (.planning/work/WORK.md), which writes BACKLOG.md itself. Use the classic /sig:add: follow ${CLAUDE_PLUGIN_ROOT}/references/add-classic.md.'
    : 'This project captures to its inbox (.planning/ISSUES-INBOX.md or FUTURE-IDEAS.md) and has no BACKLOG.md. Use the classic /sig:add: follow ${CLAUDE_PLUGIN_ROOT}/references/add-classic.md.';
}

/** stdin for `add`: `Title:` and `Section:` lines, a blank line, then the words verbatim. */
export function parseInput(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = {};
  let i = 0;
  for (; i < lines.length && lines[i].trim(); i++) {
    const m = /^(Title|Section):\s?(.*)$/i.exec(lines[i]);
    if (!m) return { error: `stdin line ${i + 1} is not a \`Title:\` or \`Section:\` line; put a blank line before the words` };
    out[m[1].toLowerCase()] = m[2].trim();
  }
  return { ...out, words: lines.slice(i + 1).join('\n') };
}

export function parseArgs(argv) {
  const o = { cmd: argv[0], kind: 'backlog' };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--bug') o.kind = 'bug';
    else if (a === '--question') o.kind = 'question';
    else if (a === '--new-section') o.newSection = true;
    else if (a === '--not-a-duplicate') o.notDuplicate = true;
    else if (a === '--keep-sensitive') o.keepSensitive = true;
    else if (a === '--title' || a === '--section') o[a.slice(2)] = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

function main(argv) {
  const say = (s) => process.stdout.write(`Signal: ${s}\n`);
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    say(`${e.message}. Usage is at the top of backlog-add.js.`);
    return 2;
  }
  const root = projectRoot(process.cwd());
  if (!root) {
    say('this folder is not in a git repository, so nothing can be filed and committed. Run `git init` first.');
    return 1;
  }
  const mode = addMode(root);
  if (o.cmd === 'mode') {
    say(mode === 'backlog' ? `mode backlog: file into .planning/${FILES[o.kind]} with this script.` : `mode ${mode}. ${classicWords(mode)}`);
    return 0;
  }
  if (o.cmd === 'sections') {
    if (mode !== 'backlog') {
      say(classicWords(mode));
      return 1;
    }
    const md = readOr(join(root, '.planning', FILES[o.kind]));
    if (o.kind === 'bug' && flatBugs(md)) {
      const bugs = parseEntries(md, { bugs: true }).filter((e) => e.item && !e.done && !e.built);
      process.stdout.write(
        `Signal: .planning/BUGS.md lists each bug as its own \`## \` heading, with no sections. A new bug is added the same way at the end: give a title and no section. Its bugs:\n` +
          bugs.map((e) => `- ${e.title}\n`).join(''),
      );
      return 0;
    }
    const secs = sectionsOf(md);
    if (!secs.length) {
      say(`.planning/${FILES[o.kind]} has no \`## \` sections yet. Name one for the item (an area of the product, such as "Accounts") and pass --new-section.`);
      return 0;
    }
    process.stdout.write(
      `Signal: the \`## \` sections of .planning/${FILES[o.kind]}, with their open items. Put the new item in the section whose items it sits with: /sig:build shows an item's section beside it before building.\n` +
        secs.map((s) => `## ${s.name}  (${s.open.length} open, ${s.done} done)\n${s.open.map((x) => `- ${x}\n`).join('')}`).join(''),
    );
    return 0;
  }
  if (o.cmd === 'add') {
    // With --title given as an argument (tests), all of stdin is the words.
    const raw = readFileSync(0, 'utf8');
    const input = o.title === undefined ? parseInput(raw) : { words: raw };
    if (input.error) {
      say(`Not filed: ${input.error}.`);
      return 1;
    }
    o.title ??= input.title;
    o.section ??= input.section;
    const r = addEntry(root, { ...o, words: input.words, date: new Date().toISOString().slice(0, 10) });
    if (!r.ok) {
      say(r.why);
      return 1;
    }
    say(
      `filed "${String(o.title).trim()}" in ${r.file}, line ${r.line}${o.section ? `, under "${String(o.section).trim()}"` : ''}${r.committed ? ', and committed' : ''}. ` +
        (o.kind === 'backlog' ? `It is not sized yet: /sig:build "${String(o.title).trim()}" or /sig:sprint sizes it with the person.` : '') +
        (r.note ? ` ${r.note}` : ''),
    );
    return 0;
  }
  if (o.cmd === 'append') {
    const raw = readFileSync(0, 'utf8');
    const input = o.title === undefined ? parseInput(raw) : { words: raw };
    if (input.error) {
      say(`Not added: ${input.error}.`);
      return 1;
    }
    const r = appendWords(root, { title: o.title ?? input.title, words: input.words, keepSensitive: o.keepSensitive, date: new Date().toISOString().slice(0, 10) });
    say(r.ok ? `added the person's words to "${r.title}" in ${r.file}, line ${r.line}${r.committed ? ', and committed' : ''}.${r.note ? ` ${r.note}` : ''}` : r.why);
    return r.ok ? 0 : 1;
  }
  say('say `mode`, `sections`, `add` or `append`. Usage is at the top of backlog-add.js.');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(real(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
