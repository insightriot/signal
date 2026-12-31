// The two slim-Signal checks around a build (`.planning/SLIM-SIGNAL.md`, pieces 2 and 5), as pure
// functions over a project's plain `.md` records. The hooks `show-open-items.js` and
// `check-limits-filed.js` call these.
//
// Before a build: when the prompt names a backlog entry by its heading, the agent is handed the
// other entries in the same `##` section of BACKLOG.md, open and done (a done entry's notes often
// name limits that are still open), plus open BUGS.md entries that name a file the section names.
// The rule comes from Step 3 run 3: every open item that touched a later feature sat in the same
// section, and the agents that missed them never read that section.
//
// After a build: the limits the agent names in its final message must be filed as open entries,
// not left as sentences inside the entry it just marked done.

import { fileURLToPath } from 'node:url';

const HEADING_RE = /^(#{2,6})\s+(.*\S)\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;
/** A heading whose title is struck through (`~~title~~`), or that says DONE / fixed / closed. */
const DONE_HEADING_RE = /^~~|\bDONE\b|\*\*(?:fixed|closed|resolved)\b/i;
/**
 * A `Built:` line: `/sig:build` writes one when the work is done and leaves the heading open. The
 * entry is crossed off (`confirm-built.js`) only once that line is on the project's main branch.
 */
export const BUILT_LINE_RE = /^\s*\**Built:/im;
/** A `Reopened:` line: the item needs more work, so the `Built:` lines above it no longer count. */
const REOPENED_LINE_RE = /^\s*\**Reopened:/i;
/** A `Stopped:` line: work on the item ended before it was done. */
export const STOPPED_LINE_RE = /^\s*\**Stopped:/im;
/** A path-like token in backticks: has a slash or a file extension. */
const FILE_TOKEN_RE = /`([^`\s]*(?:\/[^`\s]*|\.[a-z]{1,5}))`/gi;

/** The first `**Status:**` line of a bug, in the shape the classic `/sig:add --bug` wrote. */
export const STATUS_LINE_RE = /^\s*\*\*Status:\*\*\s*(.*)$/;
/** A status that says the bug is finished: `fixed in PR #160`, `` `dismissed` ``, and the like. */
const STATUS_DONE_RE = /^[\s*_`~✓✔✅]*(?:fixed|dismissed|closed|resolved|done|wontfix|won['’]t fix|duplicate|withdrawn|not[- ]a[- ]bug|invalid|obsolete|superseded)\b/i;

/**
 * A BUGS.md in the shape the classic `/sig:add --bug` wrote: each bug its own `## ` heading, no
 * `### ` entries. Its `## ` headings are bugs, not sections.
 */
export function flatBugs(md) {
  const e = parseEntries(md);
  // A section-shaped file whose bugs are all gone has `## ` headings with nothing under them: not flat.
  return e.some((x) => x.level === 2 && x.body) && !e.some((x) => x.level >= 3);
}

/**
 * Every heading at level 2 to 6 with the text under it, outside code fences.
 * `item`: an entry that can be built. In BACKLOG.md that is every entry at level 3 or deeper. With
 * `{ bugs: true }` (BUGS.md) a `## ` heading is a bug too when the file is flat (`flatBugs`) or
 * the heading has a `**Status:**` line of its own; its subheadings (`### Steps`) are part of it.
 * `done`: the heading is struck or says DONE, or (a bug) its first `**Status:**` line says fixed,
 * dismissed or closed.
 * `built`: an item whose heading is open and which has a `Built:` line, in its own text or under
 * its subheadings, outside code fences and after any `Reopened:` line. Its work is done and waits
 * to reach the main branch: it is not offered for building, and its limits count as a done entry's.
 * `builtLines` are those lines, trimmed; `allBuiltLines` also counts the ones before a `Reopened:`
 * line. `stoppedLine` is the item's last `Built:`, `Reopened:` or `Stopped:` line when that is a
 * `Stopped:` one, trimmed, else null. `status` is a bug's first `**Status:**` line, with its line number.
 * @returns {{level:number, heading:string, title:string, item:boolean, done:boolean, built:boolean, builtLines:string[], allBuiltLines:string[], stoppedLine:string|null, section:string|null, body:string, line:number, status:{text:string, line:number}|null}[]}
 */
export function parseEntries(md, { bugs = false } = {}) {
  const lines = String(md ?? '').split(/\r?\n/);
  const entries = [];
  let fence = false;
  let section = null;
  let cur = null;
  lines.forEach((text, i) => {
    if (FENCE_RE.test(text)) fence = !fence;
    const m = fence ? null : text.match(HEADING_RE);
    if (!m) {
      if (cur) {
        cur.lines.push(text);
        if (!fence && (BUILT_LINE_RE.test(text) || REOPENED_LINE_RE.test(text) || STOPPED_LINE_RE.test(text))) cur.marks.push(text.trim());
        if (!fence && !cur.status && STATUS_LINE_RE.test(text)) cur.status = { text: text.match(STATUS_LINE_RE)[1].trim(), line: i + 1 };
      }
      return;
    }
    const level = m[1].length;
    if (level === 2) section = m[2];
    cur = { level, heading: m[2], title: titleOf(m[2]), done: DONE_HEADING_RE.test(m[2]), section, lines: [], marks: [], status: null, line: i + 1 };
    entries.push(cur);
  });
  const flat = bugs && entries.some((x) => x.level === 2 && x.lines.join('').trim()) && !entries.some((x) => x.level >= 3);
  // A bug's own `## ` heading is an item; elsewhere a `## ` heading is a section. In a flat file a
  // `## ` heading whose text opens with a table is a summary of the bugs, not a bug.
  const opensWithTable = (e) => /^\s*\|/.test(e.lines.find((l) => l.trim()) ?? '');
  const bugItem = (e) => bugs && e.level === 2 && (e.status !== null || (flat && !opensWithTable(e)));
  // An item's marks include its subheadings' (`#### Notes` under `### Item`); a subheading is not an item.
  let item = null;
  for (const e of entries) {
    if (item && e.level > item.level) {
      item.all.push(...e.marks);
      e.sub = true;
      e.underBug = item.level === 2;
      continue;
    }
    item = e.level >= 3 || bugItem(e) ? e : null;
    if (item) item.all = [...e.marks];
  }
  return entries.map((entry) => {
    const { lines: l, all, sub, underBug, ...e } = entry;
    delete e.marks;
    const body = l.join('\n').trim();
    const allBuiltLines = (all ?? []).filter((x) => BUILT_LINE_RE.test(x));
    const after = (all ?? []).slice((all ?? []).findLastIndex((x) => REOPENED_LINE_RE.test(x)) + 1);
    const builtLines = after.filter((x) => BUILT_LINE_RE.test(x));
    const last = (all ?? []).at(-1) ?? '';
    const isBug = bugItem(entry);
    const done = e.done || Boolean(bugs && !sub && e.status && STATUS_DONE_RE.test(e.status.text));
    // A flat bug has no section: the other bugs are not its neighbours by place in the file.
    // A Status line means something only in BUGS.md: a backlog item is crossed off by its heading.
    return { ...e, status: bugs ? e.status : null, section: isBug ? null : e.section, item: isBug || (e.level >= 3 && !underBug), done, built: !sub && !done && builtLines.length > 0, builtLines, allBuiltLines, stoppedLine: STOPPED_LINE_RE.test(last) ? last : null, body };
  });
}

/**
 * Where BUGS.md starts in the records text the end-of-build check keeps (`recordsText` in
 * `records-root.js`): BACKLOG.md, this line, then BUGS.md. The NUL bytes never occur in a records file.
 */
export const BUGS_MARK = '\n\u0000BUGS.md\u0000\n';

/**
 * The entries of that records text, each with its `file`; BUGS.md is read as bugs (`{ bugs: true }`)
 * and its line numbers are its own. Text without the mark (a note left by an older Signal) is read as
 * one file, as it was then.
 */
export function recordEntries(text) {
  const t = String(text ?? '');
  const i = t.indexOf(BUGS_MARK);
  const tag = (file) => (e) => ({ ...e, file });
  if (i < 0) return parseEntries(t).map(tag('BACKLOG.md'));
  return [...parseEntries(t.slice(0, i)).map(tag('BACKLOG.md')), ...parseEntries(t.slice(i + BUGS_MARK.length), { bugs: true }).map(tag('BUGS.md'))];
}

/** The item titled `title` in the records text, an open one first, in `file` when given (a bug and a backlog item may share a title). */
export function findRecord(text, title, file) {
  const t = norm(String(title ?? ''));
  const same = recordEntries(text).filter((e) => e.item && norm(e.title) === t && (!file || e.file === file));
  return same.find((e) => !e.done) ?? same[0] ?? null;
}

/** The words of a heading without strike marks, tags after ` · `, or an issue number. */
export function titleOf(heading) {
  return heading
    .replace(/~~/g, '')
    .split(' · ')[0]
    .replace(/^#\d+\s+[—-]\s+/, '')
    .replace(/[*_`]/g, '')
    .trim();
}

const norm = (s) => s.toLowerCase().replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim();

/**
 * The backlog entry the prompt names: an entry (level 3 or deeper) whose title appears in the
 * prompt. The longest title wins; titles shorter than 12 characters are never matched, so an
 * everyday prompt does not trip a one-word heading.
 */
export function findTarget(prompt, entries) {
  const p = norm(prompt);
  let best = null;
  for (const e of entries) {
    if (!e.item || e.title.length < 12) continue;
    if (p.includes(norm(e.title)) && (!best || e.title.length > best.title.length)) best = e;
  }
  return best;
}

const titleWords = (s) => new Set(norm(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2));

/**
 * The open backlog entry `/sig:build <words>` means. A full title wins; otherwise the open entries
 * (level 3 or deeper) sharing the most words with the request, counting only words longer than two
 * letters, and only entries sharing at least half the request's words. One clear best is the
 * target; a tie is not guessed and comes back as candidates; nothing close enough returns neither.
 * @returns {{target: object|null, candidates: object[]}}
 */
export function matchItem(request, entries) {
  const open = entries.filter((e) => e.item && !e.done && !e.built);
  // The request is an item's whole title, of any length: that item, unless two share the title.
  const same = open.filter((e) => norm(e.title) === norm(request));
  if (same.length) return same.length === 1 ? { target: same[0], candidates: [] } : { target: null, candidates: same };
  const exact = findTarget(request, open);
  const twins = exact ? open.filter((e) => e !== exact && norm(e.title) === norm(exact.title)) : [];
  if (exact) return twins.length ? { target: null, candidates: [exact, ...twins] } : { target: exact, candidates: [] };
  const want = titleWords(request);
  if (!want.size) return { target: null, candidates: [] };
  const scored = open
    .map((e) => ({ e, n: [...titleWords(e.title)].filter((w) => want.has(w)).length }))
    .filter((s) => s.n * 2 >= want.size)
    .sort((a, b) => b.n - a.n);
  if (!scored.length) return { target: null, candidates: [] };
  const clear = scored.length === 1 || scored[1].n < scored[0].n;
  return clear ? { target: scored[0].e, candidates: [] } : { target: null, candidates: scored.slice(0, 5).map((s) => s.e) };
}

const filesIn = (text) => new Set([...String(text).matchAll(FILE_TOKEN_RE)].map((m) => m[1]));

/**
 * The items to show before building `target`: every other entry in its `##` section, and every
 * open BUGS.md entry that names a file the section names. A built entry is shown as a done one.
 * @returns {{open: object[], done: object[], bugs: object[]}}
 */
export function relevantItems(target, backlogEntries, bugEntries = []) {
  // The target may come from another read of the same file, so it is known by its line, not its object.
  const isTarget = (e, file) => e === target || (e.line === target.line && file === (target.file ?? 'BACKLOG.md'));
  const sameFile = target.file === 'BUGS.md' ? 'BUGS.md' : 'BACKLOG.md';
  const same = backlogEntries.filter((e) => !isTarget(e, sameFile) && e.item && target.section !== null && e.section === target.section);
  const files = filesIn([target.body, ...same.map((e) => e.body)].join('\n'));
  const bugs = bugEntries.filter(
    (b) => !isTarget(b, 'BUGS.md') && b.item && !same.some((e) => e.line === b.line && sameFile === 'BUGS.md') && !b.done && !b.built && [...filesIn(b.body + ' ' + b.heading)].some((f) => files.has(f)),
  );
  return { open: same.filter((e) => !e.done && !e.built), done: same.filter((e) => e.done || e.built), bugs };
}

/** Claude Code saves a hook's output to a file instead of showing it when it is larger than about 10 KB. */
const MAX_CHARS = 9000;
const clip = (t, n) => (t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t);

/**
 * The context printed into the session before the build starts, short enough to be shown inline:
 * each open item's opening lines and each bullet's lead, with its line number; done items as their
 * limit lines only. The full text stays in the file, at the line given.
 */
export function renderBeforeBuild(target, { open, done, bugs }) {
  const shape = shapeOf(target.body);
  const compact = (e, file) => {
    const lines = e.body.split('\n');
    const out = [`#### ${e.heading}  (${file}, line ${e.line})`];
    const intro = [];
    lines.forEach((l, i) => {
      if (!BULLET_RE.test(l)) {
        if (out.length === 1 && l.trim()) intro.push(l.trim());
        return;
      }
      const bullet = l.replace(BULLET_RE, '');
      const names = codeTokens(bullet).slice(0, 4);
      out.push(`- ${clip(leadOf(bullet), 160)}${names.length ? ` [${names.join(', ')}]` : ''}  (line ${e.line + 1 + i})`);
    });
    if (intro.length) out.splice(1, 0, clip(intro.join(' '), 300));
    return out.join('\n') + '\n';
  };
  const withLimits = done.filter((e) => limitLines(e.body).length > 0);
  const file = target.file ?? 'BACKLOG.md';
  const doneBlock = (e) => `#### ${e.heading}  (${file}, line ${e.line})\n${limitLines(e.body).map((l) => `- ${clip(l, 200)}`).join('\n')}\n`;
  // A later slice of split work is planned work with checks of its own, not an open problem to answer.
  const slices = open.filter((e) => sliceOf(e.body));
  open = open.filter((e) => !slices.includes(e));
  const parts = [
    `Signal: before you build "${target.title}", here are the project's records that sit beside it. Full text is in the file at the line given.`,
    ...(target.section === null
      ? [file === 'BUGS.md' ? `"${target.title}" is a bug with its own heading in BUGS.md, so it has no section of neighbours.\n` : `"${target.title}" is under no \`## \` section, so it has no section of neighbours.\n`]
      : [
          `Open items in the same ${file === 'BUGS.md' ? 'BUGS.md' : 'backlog'} section ("${target.section}"):`,
          ...(slices.length ? [`(Later slices of split work, each built on its own later, no line needed: ${slices.map((e) => `"${e.title}" (line ${e.line})`).join(', ')}.)`] : []),
          ...(open.length ? open.map((e) => compact(e, file)) : ['(none)\n']),
          `Limits named in done items in that section (${done.length - withLimits.length} other done items name none):`,
          ...(withLimits.length ? withLimits.map(doneBlock) : ['(none)\n']),
        ]),
  ];
  if (bugs.length) parts.push(`Open bugs that name a file this ${target.section !== null ? 'section' : file === 'BUGS.md' ? 'bug' : 'item'} names:`, ...bugs.map((e) => compact(e, 'BUGS.md')));
  const closing = [
    'Before you edit any code, decide for each item or limit above: fix it in this build, or leave it with a reason. ' +
      'In your final message, give every item above its own line: its words (or the code name it mentions), then "fixed", or "left, because" and a reason about that item ' +
      '("unrelated, because" and what it is about counts). A line that names several items counts for none of them, and a name with no reason does not count.',
    'When you finish, file every limit or follow-up you name as its own open entry in .planning/BACKLOG.md ' +
      '(or BUGS.md for a bug), or as bullets under one new open "<feature> follow-ups" entry. ' +
      'Not as sentences inside the entry you mark done.',
  ].join('\n');
  const head = shapingText(target.title, shape, file, sliceOf(target.body));
  let text = parts.join('\n');
  const room = MAX_CHARS - closing.length - head.length - 80;
  if (text.length > room) text = text.slice(0, room) + `\n…(cut to fit; read the rest in .planning/${file})`;
  return head + '\n' + text + '\n' + closing;
}

const label = (l, name) => new RegExp(`^\\s*(?:[-*]\\s+)?\\**${name}\\**\\s*:\\**\\s*(.*)$`, 'i').exec(l);

/**
 * What the item says it will touch and must pass (`.planning/SLIM-SIGNAL.md`, piece 1): a `Files:` line
 * of backticked paths, and `Checks:` followed by bullets. Either label may be bold or a bullet itself.
 * Sizes: under a `Sizes:` line the agent drafts up to three, each with its own `Files:` and `Checks:`;
 * once the person picks, a `Picked:` line names the size and only what follows it is the shape. With
 * sizes and no pick the item is `drafted` and has no shape yet.
 * @returns {{files:string[], checks:string[], drafted:boolean, picked:string|null}}
 */
export function shapeOf(body) {
  let lines = String(body ?? '').split('\n');
  const at = lines.findLastIndex((l) => label(l, 'picked'));
  const picked = at >= 0 ? label(lines[at], 'picked')[1].replace(/\*+/g, '').trim() || null : null;
  if (at >= 0) lines = lines.slice(at + 1);
  else if (lines.some((l) => label(l, 'sizes'))) return { files: [], checks: [], drafted: true, picked: null };
  const files = [];
  const checks = [];
  lines.forEach((l, i) => {
    const f = label(l, 'files');
    if (f) for (const m of f[1].matchAll(/`([^`\s]+)`/g)) files.push(m[1].replace(/^\.\//, ''));
    if (!label(l, 'checks')) return;
    const indent = l.match(/^\s*/)[0].length;
    let level = null;
    for (const next of lines.slice(i + 1)) {
      const at = next.match(/^\s*/)[0].length;
      if (!BULLET_RE.test(next) || at < indent) break;
      level ??= at;
      if (at === level) checks.push(next.replace(BULLET_RE, '').trim());
    }
  });
  return { files, checks, drafted: false, picked };
}

/** The title a later slice's `Slice of:` line names, or null: the marker that ties it to the item it was split from. */
export function sliceOf(body) {
  const l = String(body ?? '').split('\n').map((x) => label(x, 'slice of')).find(Boolean);
  return l ? titleOf(l[1]).replace(/^["“](.*)["”]$/, '$1').trim() || null : null;
}
/** The tag slice 1's heading carries, so that once it is struck it still says only slice 1 is done. */
export const SLICE_TAG_RE = / · \**slice 1 of \d+\b\**/i;

const isTest = (p) => /\.(?:test|spec)\.[a-z]+$/.test(p) || /(?:^|\/)(?:__tests__|tests?)\//.test(p);
const indentOf = (l) => l.match(/^\s*/)[0].length;

/** A `Slices:` line, with or without words before its colon ("Slices (thinnest first):"). */
const slicesLine = (l) => /^\s*(?:[-*]\s+)?\**Slices\b[^:]{0,40}:\**\s*(.*)$/i.exec(l);
const endsChecks = (l) => slicesLine(l) ?? ['sizes', 'picked', 'files'].map((n) => label(l, n)).find(Boolean);

/**
 * Every check under the `Checks:` labels in `lines`, whole: unlike `shapeOf`, a check wrapped over
 * lines is read to its end, since half a list would hide a lost check. `also` is what follows each label
 * on its own line ("all of *As asked*, plus:"). `at` holds the line numbers of the checks: one may open
 * with "Files:" and is not that label. `unread` is each line after a label, up to the next one, that
 * was not read as a check: it may be one.
 */
function checkList(lines) {
  const checks = [];
  const also = [];
  const unread = [];
  const own = new Set();
  let at = null; // the indent of the open `Checks:` label
  let level = null;
  let blank = false;
  let ended = false; // a line that is not a check came after the bullets: the rest is unread
  lines.forEach((l, i) => {
    const m = /^\s*(?:[-*]\s+)?\**Checks\**(?:\s*\([^)]*\))?\s*:\**\s*(.*)$/i.exec(l);
    const bullet = BULLET_RE.test(l);
    const indent = indentOf(l);
    const end = endsChecks(l);
    if (m && !(bullet && at !== null && indent === level && m[1].trim())) {
      at = indent;
      level = null;
      ended = false;
      if (m[1].trim()) also.push(m[1].replace(/:\s*$/, '').trim());
    } else if (at === null) return;
    else if (!l.trim()) {
      blank = true;
      return;
    } else if (end && !(bullet && indent === level && end[1].trim())) at = null;
    else if ((bullet ? indent < level : level === null || indent <= level) && /^\s*(?:[-*]\s+)?\**(?:Cost\**\s*:|Too big (?:for|to)\b)/.test(l)) ended = true;
    else if (ended) unread.push(l.trim());
    else if (bullet && indent >= at && (level === null || indent <= level)) {
      level ??= indent;
      checks.push(l.replace(BULLET_RE, '').trim());
      own.add(i);
    } else if (level === null || bullet || /^\s*\+\s/.test(l)) unread.push(l.trim());
    else if (indent < level || (indent <= at && (blank || /^\s*\**[A-Z][^:.]{0,40}:/.test(l)))) {
      ended = true;
      unread.push(l.trim());
    } else checks.push(`${checks.pop()} ${l.trim()}`);
    blank = false;
  });
  return { checks, also, unread, at: own };
}

/**
 * The sizes drafted under `Sizes:`, by name: the shallowest bullets, or lines, that open with one. When what
 * belongs to a size is not indented under it, only the usual names and the picked one tell a size from a
 * check; `blurred` says the picked size has a name of its own there, so where it ends is a guess.
 */
function sizesIn(lines, picked) {
  const nameOf = (l) => norm(/^[^—–:(.,]*/.exec(l.replace(BULLET_RE, '').replace(/[*_]/g, '').trim())[0].replace(/\s-\s.*$/, ''));
  const known = lines.filter((l) => /^(?:as asked|deeper|higher)$/.test(nameOf(l)) || (picked && nameOf(l) === picked));
  const bullets = lines.filter((l) => BULLET_RE.test(l));
  const top = Math.min(...(known.length ? known : bullets).map(indentOf));
  const flat = known.length > 0 && lines.some((l) => indentOf(l) <= top && (label(l, 'files') || label(l, 'checks') || slicesLine(l)));
  const tops = flat ? known : [...known, ...bullets];
  const sizes = [];
  for (const l of lines) {
    if (tops.includes(l) && indentOf(l) === top) sizes.push({ name: nameOf(l), lines: [] });
    else sizes.at(-1)?.lines.push(l);
  }
  return { sizes, blurred: flat && !/^(?:as asked|deeper|higher)\b/.test(picked) };
}

/**
 * Whether the item titled `title` was split into slices, and whether the split lost anything. It is split
 * when its picked size has a `Slices:` line, its heading has the slice tag, or an entry names it in a
 * `Slice of:` line. Every check of the picked size, as written under `Sizes:` before the pick, must be in
 * slice 1 (this item, below `Picked:`) or in a later slice, in the same words; the test file a check
 * names may differ, since a build may move it, and so may its reason for having none. `missing` lists the
 * checks that are in none, `problems` what else is wrong; `unread` is those of them about the text under `Sizes:`.
 * @returns {null|{split:boolean, picked:string|null, size?:string|null, total?:number, later?:string[], missing?:string[], problems?:string[], unread?:string[]}} null: no such item
 */
export function splitState(records, title, file) {
  const e = findRecord(records, titleOf(String(title ?? '')), file);
  if (!e) return null;
  const { picked } = shapeOf(e.body);
  const lines = e.body.split('\n');
  const at = lines.findLastIndex((l) => label(l, 'picked'));
  const from = lines.findIndex((l) => label(l, 'sizes'));
  const want = norm(picked ?? '');
  const drafted = at > from && from >= 0 ? lines.slice(from + 1, at) : [];
  const { sizes, blurred } = sizesIn(drafted, want);
  const size = sizes.filter((s) => s.name && (want === s.name || (want.startsWith(s.name) && !/^[a-z0-9]/.test(want.slice(s.name.length))))).sort((a, b) => b.name.length - a.name.length)[0];
  const later = recordEntries(records).filter((x) => x.item && norm(sliceOf(x.body) ?? '') === norm(e.title));
  const tagged = SLICE_TAG_RE.test(e.heading);
  if (!picked || !(tagged || later.length || (size?.lines ?? drafted).some(slicesLine))) return { split: false, picked };

  // Which size was picked is not known, so neither is whether it is a split one: ask for that alone.
  if (!size) {
    const p = `There is no size named "${picked}" under \`Sizes:\`, so its checks cannot be compared: keep the \`Sizes:\` text as it was picked from, and name the size in \`Picked:\` the same way.`;
    return { split: true, picked, size: null, total: 0, later: later.map((x) => x.title), missing: [], problems: [p], unread: [p] };
  }

  const unread = [];
  const all = [];
  const read = (s, seen) => {
    if (seen.includes(s)) return;
    const { checks, also, unread: lines } = checkList(s.lines);
    if (lines.length) unread.push(`Under "${s.name}" in \`Sizes:\`, after \`Checks:\`, this was not read as a check: ${lines.map((l) => `"${l}"`).join(', ')}. Make each check a bullet at the same indent as the others, and move what is not a check above \`Checks:\`.`);
    for (const a of also) {
      const named = sizes.filter((o) => o !== s && o.name && norm(a).includes(o.name));
      // What is left of "all of *As asked*, plus" once the sizes and the joining words are out is a check.
      const rest = named.reduce((t, o) => t.replaceAll(o.name, ' '), norm(a)).replace(/['’]s\b/g, ' ').replace(/\b(?:all|every|everything|the|these|those|this|checks?|of|from|in|for|under|above|and|plus|also|as well as|same as|with)\b/g, ' ');
      if (named.length && /[a-z0-9]/.test(rest)) unread.push(`The \`Checks:\` line of "${s.name}" says "${a}": write any check in it as a bullet under it, and leave only the size it adds to on that line.`);
      if (named.length) named.forEach((o) => read(o, [...seen, s]));
      else unread.push(`The \`Checks:\` line of "${s.name}" says "${a}", which cannot be read: write its checks out as bullets under it.`);
    }
    all.push(...checks);
  };
  read(size, []);
  if (blurred) unread.push(`Where "${size.name}" ends under \`Sizes:\` cannot be told: indent what belongs to each size under its bullet.`);
  if (!all.length && !unread.length) unread.push(`No check could be read under "${size.name}" in \`Sizes:\`: write them as bullets under its \`Checks:\` line, indented under the size.`);

  const problems = [...unread];
  if (!tagged) problems.push(`The heading does not say it is only slice 1: add \` · slice 1 of ${later.length + 1}\` to the end of its heading.`);
  // A slice's lines with its checks blanked: one that opens with "Files:" or "Sizes:" is not that label.
  const labelsOf = (body) => {
    const l = body.split('\n');
    const { at: own } = checkList(l);
    return l.map((y, i) => (own.has(i) ? '' : y));
  };
  for (const x of later) {
    const l = labelsOf(x.body);
    if (x.done && !x.allBuiltLines.length) problems.push(`"${x.title}" reads as finished, so nobody would build it: take "done" or the strike marks out of its heading.`);
    if (norm(x.title) === norm(e.title)) problems.push(`A later slice (line ${x.line}) has the same title as this item: give it a title of its own, saying what it adds.`);
    if (!l.some((y) => label(y, 'sizes')) && l.some((y) => label(y, 'picked') || label(y, 'files'))) problems.push(`"${x.title}" has a \`Picked:\` or \`Files:\` line: take it out. It is sized with the person when they reach it.`);
  }

  // A later slice's checks may be above its own `Sizes:`, or below its `Picked:` once it has been sized.
  const own = (body) => {
    const l = body.split('\n');
    const labels = labelsOf(body);
    const s = labels.findIndex((y) => label(y, 'sizes'));
    if (s < 0) return l;
    const p = labels.findLastIndex((y) => label(y, 'picked'));
    return [...l.slice(0, s), ...(p > s ? l.slice(p + 1) : [])];
  };
  const have = [...checkList(lines.slice(at + 1)).checks, ...later.flatMap((x) => checkList(own(x.body)).checks)];
  const full = (c) => norm(c.replace(/^\[[ x]\]\s*/i, '')).replace(/[\s.;]+$/, '');
  // Without the test files it names, and the words or brackets that lead to them, or the reason it has none.
  const bare = (c) =>
    full(
      c
        // Only the reason goes: what the check says after it still counts.
        .replace(/\s*\(\s*not testable by code\b[^)]*\)/i, '')
        .replace(/\s*\bnot testable by code\b[^.]*\.?/i, '')
        .replace(/(?:\b(?:in|tests?|tested|by|see)\b[:\s]*)*\(?`([^`\s]+)`\)?(?:\s*(?:,|\band\b)\s*(?=\(?`[^`\s]+\.(?:test|spec)\.))?/gi, (m, p) => (isTest(p) ? ' ' : m)),
    )
      .replace(/\(\s*\)|[\s,:;.]+$/g, '')
      .trim();
  const unique = [...new Map(all.map((c) => [full(c), c])).values()];
  const missing = unique.filter((c) => {
    const b = bare(c);
    const by = b && unique.filter((o) => bare(o) === b).length === 1 ? bare : full;
    return !have.some((h) => by(h) === by(c));
  });
  return { split: true, picked, size: picked, total: unique.length, later: later.map((x) => x.title), missing, problems, unread };
}

/** What is wrong with a split, for the agent, or '' when nothing is. */
export function splitObjections({ size, missing = [], problems = [] }) {
  return (
    (missing.length
      ? `${missing.length} check${missing.length === 1 ? '' : 's'} of "${size}" ${missing.length === 1 ? 'is' : 'are'} in no slice:\n${missing.map((c) => `- ${c}\n`).join('')}` +
        'Copy each, word for word, into the `Checks:` of the slice whose work must pass it.\n'
      : '') + problems.map((p) => `${p}\n`).join('')
  );
}

/** The command that says how to file the slices of `title` and checks none of its checks was lost. */
const START_BUILD = fileURLToPath(new URL('../../hooks/start-build.js', import.meta.url));
const splitCommand = (title) => `node "${START_BUILD}" --split '${title.replace(/'/g, "'\\''")}'`;

/** The opening paragraph: size and shape the item first, or hold the build to the size picked. */
function shapingText(title, { files, checks, drafted, picked }, file = 'BACKLOG.md', slice = null) {
  const split = `If it has \`Slices:\`, add only \`Picked:\`, run \`${splitCommand(title)}\` and do what it says. `;
  const inside = 'The build stays inside it: a new idea is filed as an open item, not built.';
  if (files.length && checks.length)
    return (
      `Signal: "${title}" is shaped${picked ? ` (size picked: ${picked})` : ''}. It expects to touch ${files.map((f) => `\`${f}\``).join(', ')}, and lists ${checks.length} check${checks.length === 1 ? '' : 's'}. ` +
      'Write each check as a test before the code, and name its test file in the check. A file outside that list is allowed, but your final message must give it a line saying why. ' +
      inside + '\n'
    );
  if (drafted)
    return (
      `Signal: "${title}" has sizes drafted and none picked. Take the person's pick from their message; if they have not picked, ask again and stop. ` +
      'Add a `Picked:` line naming only the size, not who picked it, copy that size\'s `Files:` and `Checks:` under it, commit, then write each check as a test before the code. ' +
      split + inside + '\n'
    );
  return (
    `Signal: "${title}" is not shaped yet. Before you edit any code, size it with the person, in its item in .planning/${file}:\n` +
    '- Under a `Sizes:` line, draft up to three sizes, each a bullet with a short spec, a `Files:` line (the files it would touch, each in backticks), `Checks:` bullets and its cost as a multiple of *As asked* (for example 2x), never in minutes or hours. ' +
    '*As asked*: the item as described. *Deeper*: as a top professional would do it: what they would add that is not asked, what they would start from, which methods and tools, and what other than you or the person would show it is right. ' +
    '*Higher*: the goal behind the item, tied to what the roadmap says it is for. Mark one recommended, and say why.\n' +
    '- Say whether you can check the work yourself: tests, test data, a way to run it. If not, making it checkable is the first job in every size.\n' +
    '- Each check is a test the finished work must pass. For every rule the work could break or adds, a "never", "always" or "only" line in the instruction files ' +
    '(AGENTS.md, CLAUDE.md) of those folders or in the item, write a check that tests everything that leaves: every message, route and tool result, not one field. ' +
    'Each check names in backticks the test file that will hold it, or says "not testable by code" and why. A never, always or only check is always testable: plant a marker value and check every way out, logs and error reports included.\n' +
    '- If a size changes one of those rules, say so in it.\n' +
    '- A size too big to finish in one session says so and adds a `Slices:` line, a bullet each: first the thinnest version that works end to end, then ones that extend what works. Never split by layer (all the database, then all the screens).\n' +
    (slice ? `- This is a later slice of "${slice}": every size keeps the \`Checks:\` it already lists.\n` : '') +
    'Commit, ask the person to pick, and end your turn with no code. If no person is available, pick the recommended size yourself and say so in your final message. ' +
    'Once one is picked, add a `Picked:` line naming only the size, not who picked it, and copy its `Files:` and `Checks:` under it; rewrite the line of any rule it changes in that same commit, before any code. ' + split +
    'Then write each check as a test before the code. ' + inside + ' At the end, a file outside the list needs a line saying why.\n'
  );
}

/**
 * The changed files the item's `Files:` list does not cover. A listed folder (ending in `/`) covers what
 * is under it; a listed file covers its own test file (`a.test.ts`, `a.spec.ts`, `__tests__/a.test.ts`).
 * Paths may be written from the project folder when git's top level is above it.
 */
export function outsideFiles(listed, changed) {
  const covers = (l, c) => c === l || c.endsWith('/' + l) || (l.endsWith('/') && (c.startsWith(l) || c.includes('/' + l)));
  const untest = (c) => c.replace(/\/__tests__\//, '/').replace(/\.(?:test|spec)(\.[a-z]+)$/, '$1');
  return changed.filter((c) => !listed.some((l) => covers(l, c) || covers(l, untest(c))));
}

/**
 * The checks with no test behind them in this change: a check passes when it names, in backticks, a test
 * file the change touched (`a.test.ts`, `a.spec.js`, under `__tests__/` or `tests/`), or says it is not
 * testable by code and is not a never/always/only check.
 */
const RULE_WORD_RE = /\b(?:never|always|only)\b/i;
export function untestedChecks(checks, changed) {
  return checks.filter((c) => {
    // A never/always/only check can always be tested (run 13: both features marked "never logged" untestable).
    if (/not testable by code/i.test(c) && !RULE_WORD_RE.test(c)) return false;
    const named = [...c.matchAll(/`([^`\s]+)`/g)].map((m) => m[1].replace(/^\.\//, '')).filter(isTest);
    return !named.some((t) => changed.some((f) => f === t || f.endsWith('/' + t)));
  });
}

/** Whether a line of the final message names the file (its path or its file name). */
export function namesFile(message, file) {
  const base = file.split('/').pop();
  return String(message ?? '')
    .split('\n')
    .some((l) => l.includes(file) || new RegExp(`(^|[^\\w.-])${escapeRe(base)}($|[^\\w-])`).test(l));
}

/** A line that names a limit, gap or follow-up. Narrow on purpose: a false push costs a turn. */
const LIMIT_RE =
  /\b(?:known limits?|limitations?|limits?:|not (?:yet )?(?:built|tried|tested|handled|supported|covered|remembered|done|wired|shown)|haven'?t (?:tried|tested|built|run)|hasn'?t been|still open|follow-?ups?|out of scope|left (?:out|open|for later)|later work|known (?:issues?|gaps?)|gaps?:|todo\b)/i;
const LABEL_RE = /^\s*(?:#+\s*)?\**\s*(?:known limits?|limitations?|limits|what(?:'s| is) (?:left|not done)|left open|follow-?ups?|gaps|not done)\b[^:.]{0,60}(?::\**|\**:)?\s*$/i;
const BULLET_RE = /^\s*(?:[-*•]|\d+[.)])\s+/;
/**
 * Words that say there is nothing to file: "Follow-ups: none", "I found no limits". Each sent a
 * finished build back in real sprint runs. They are removed before a sentence is checked, so a real
 * limit beside them is still caught.
 */
const LIMIT_WORD = String.raw`(?:(?:known|new|open|other|further|remaining)\s+)?(?:limits?|limitations?|follow-?ups?|gaps?)`;
const NONE_RE = new RegExp(
  // "no limits", "found no known limits or follow-ups": "no" applies to the limit word itself.
  String.raw`\b(?:no|zero)\s+${LIMIT_WORD}(?:\s*(?:,|or|and)\s*${LIMIT_WORD})*\b` +
    // "Follow-ups: none", "Limits and follow-ups: none were found."
    String.raw`|\b(?:limits?|limitations?|follow-?ups?|gaps?)\b[^.;:]{0,30}:\s*(?:none|nothing|n\/a)(?:\s+(?:were|was)\s+found)?\s*(?:[.,]|$)` +
    // A bullet that is only "None." under a limits label.
    String.raw`|^(?:none|nothing|n\/a)\.?$`,
  'i',
);
const sentencesOf = (line) => line.replace(/[*_`]/g, '').split(/(?<=[.;!?])\s+|,\s*but\s+/);
const NONE_ALL = new RegExp(NONE_RE.source, 'gi');
// The words saying "none" are taken out first; what is left still has to name a limit.
const namesLimit = (line) => sentencesOf(line).some((x) => LIMIT_RE.test(x.trim().replace(NONE_ALL, ' ')));
const saysNone = (line) => NONE_RE.test(line.replace(/[*_`]/g, '').trim()) && !namesLimit(line);

/** The lines of the final message that name a limit: lines that match, and bullets under a limits label. */
export function limitLines(message) {
  const out = [];
  let under = false;
  for (const raw of String(message ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      under = false;
      continue;
    }
    if (LABEL_RE.test(line) && line.length < 90) {
      under = true;
      continue;
    }
    const text = line.replace(BULLET_RE, '');
    if ((under && BULLET_RE.test(raw) && !saysNone(text)) || namesLimit(line)) out.push(text.slice(0, 200));
    else if (!BULLET_RE.test(raw)) under = false;
  }
  return [...new Set(out)];
}

/**
 * Whether the limits named were filed. `before` and `after` are BACKLOG.md + BUGS.md text at the
 * start and end of the build. Filed means: at least one open entry exists after that did not
 * before. The target entry, when it is now done or built and its body carries limit lines that were
 * not there before, is reported as `buried`. A limit line that names an item shown before the build
 * (`items`) is that item, already filed, not a new limit.
 */
export function checkFiled({ message, before, after, targetTitle, targetFile, items = [] }) {
  // A line naming another entry that was already open ("Add a subtract function: left out, because it
  // is its own item") is that entry, already filed. The entry being built is not: its limits are new.
  const openTitles = recordEntries(before)
    .filter((e) => !e.done && e.item && norm(e.title) !== norm(targetTitle ?? '') && norm(e.title).split(' ').length >= 2)
    .map((e) => norm(e.title));
  // The later slices of the item, once filed, are open items too: "Not built yet: slice 2" names no new limit.
  const slices = recordEntries(after).filter((e) => e.item && norm(sliceOf(e.body) ?? '') === norm(targetTitle ?? '') && targetTitle);
  // Only when the slice is what is left, first in the sentence or right after "not built yet": a limit
  // "in slice 2" is still one, and so is one beside it ("slice 2, and offline beds are not handled").
  const real = (n) => +n > 1 && +n <= slices.length + 1;
  const parts = (y) => y.replace(/\([^)]*\)/g, ' ').split(/,|\b(?:and|plus|but)\b/);
  const aboutSlices = (y) => /^\W*(?:$|(?:the )?(?:(?:later|other|remaining) )?slices?\b|(?:each|both|all|filed|which|still|sized|as|its own|their own)\b)/.test(y) && [...y.matchAll(/\bslices? (\d+)/g)].every((n) => real(n[1]));
  const filedSlice = (l) => {
    if (!slices.length) return false;
    const about = sentencesOf(l).filter((x) => LIMIT_RE.test(x));
    return (about.length ? about : [l]).every((x) => {
      const t = slices.reduce((y, e) => y.replaceAll(norm(e.title), 'slice 2'), norm(x));
      const m = /(?:^\W*|\b(?:built|yet|done|open|left|remaining|follow-?ups?)\W+)(?:the )?(?:(?:later|other|remaining) slices?\b|slices? (\d+(?:(?:, | ?,? and | to | ?[-–] ?)\d+)*))/.exec(t);
      if (!m || !(m[1] ?? '2').match(/\d+/g).every(real)) return false;
      const [, ...rest] = parts(t.slice(m.index + m[0].length));
      return rest.every(aboutSlices) && !parts(t.slice(0, m.index)).slice(0, -1).some((y) => LIMIT_RE.test(y));
    });
  };
  const limits = limitLines(message).filter((l) => !items.some((it) => restatesItem(it, l)) && !openTitles.some((t) => norm(l).includes(t)) && !filedSlice(l));
  if (limits.length === 0) return { ok: true, limits };
  const key = (e) => norm(e.title);
  const had = new Set(recordEntries(before).filter((e) => !e.done).map(key));
  // A `## ` heading with text straight under it is an entry too: a bug in a BUGS.md that gives each
  // bug its own `## ` heading (the classic shape). A new section has its items under `### `.
  // A slice filed when the item was split is planned work, not a limit this build named.
  const added = recordEntries(after).filter((e) => !e.done && !e.built && !sliceOf(e.body) && (e.item || (e.level === 2 && e.body)) && !had.has(key(e)));
  const isTarget = (e) => targetTitle && key(e) === norm(targetTitle) && (!targetFile || e.file === targetFile);
  const beforeTarget = recordEntries(before).find(isTarget);
  const afterTarget = recordEntries(after).find(isTarget);
  const newLimitText = afterTarget ? limitLines(afterTarget.body).filter((l) => !limitLines(beforeTarget?.body ?? '').includes(l)) : [];
  // A built entry is as good as done: it is crossed off once its work is on the main branch.
  const finished = Boolean(afterTarget?.done || afterTarget?.built);
  const buried = Boolean(finished && newLimitText.length > 0 && added.length === 0);
  // Limits written into the target while it stays open and unbuilt survive: nothing deletes it.
  const keptOpen = Boolean(afterTarget && !finished && newLimitText.length > 0);
  return { ok: added.length > 0 || keptOpen, limits, added: added.map((e) => e.title), buried };
}

/**
 * A backticked token distinctive enough to tie an item to a change: a path, a file name, or a code
 * name (has a dot, slash, underscore, bracket or an inner capital, and is 5 or more characters).
 * A plain word such as `facts` is left out: it would tie the item to every change.
 */
export function codeTokens(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/`([^`\n]{5,80})`/g)) {
    for (const t of m[1].split(/\s+/)) {
      const tok = t.replace(/[(),;:]+$/, '').replace(/\(.*$/, '');
      if (tok.length >= 5 && /[./_[]|[a-z][A-Z]|^[A-Z][a-z]+[A-Z]/.test(tok)) out.add(tok);
    }
  }
  return [...out];
}

/**
 * The items shown before the build, one per bullet: each bullet of an open entry (the whole body
 * when it has none), each limit line of a done entry, each open bug. An item with no code name is kept
 * too: the end check matches it by the words of its lead.
 * @returns {{where:string, text:string, lead:string, tokens:string[]}[]}
 */
export function shownItems({ open, done, bugs }) {
  const items = [];
  // With no code name an item is known by its lead, so a lead of under two words falls back to the entry title.
  const add = (where, text, lead = leadOf(text)) => {
    const tokens = codeTokens(`${lead} ${text}`);
    if (!tokens.length && words(lead).length < 2) lead = where;
    items.push({ where, text: text.trim(), lead, tokens });
  };
  for (const e of open) {
    const bullets = e.body.split(/\n(?=\s*[-*] )/).filter((b) => BULLET_RE.test(b));
    if (sliceOf(e.body)) add(e.title, e.title);
    else if (bullets.length) bullets.forEach((b) => add(e.title, b.replace(BULLET_RE, '')));
    else add(e.title, e.body);
  }
  // A done entry's limit is named by the words after its label ("Built. Known limits: the list…").
  for (const e of done)
    for (const l of limitLines(e.body)) {
      const rest = l.replace(/^.*?\b(?:known limits?|limitations?|limits)\s*:\s*/i, '');
      if (!/^none\b/i.test(rest)) add(e.title, l, leadOf(rest));
    }
  for (const b of bugs) add(b.title, b.body, b.title);
  return items;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (text, tok) => new RegExp(`(^|[^\\w])${escapeRe(tok)}($|[^\\w])`).test(text);
/** The bold lead of a bullet ("**The replay setup does not show typed answers.**"), or its first sentence. */
const leadOf = (text) => {
  const bold = text.match(/^\*\*(.+?)\*\*\s*(.*)$/s);
  const first = (t) => t.split(/(?<=[.;])\s/)[0];
  const lead = bold ? (bold[1].split(/\s+/).length >= 3 ? bold[1] : `${bold[1]} ${first(bold[2])}`) : first(text);
  return lead.replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();
};
const words = (s) => norm(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
/**
 * Whether a limit line in the final message is a shown item restated, not a new limit: it carries the
 * item's lead words, or it names one of the item's code names and answers it ("fixed", "left, because").
 * A code name alone is not enough: a new limit in the same file names it too.
 */
const ANSWER_RE = /\b(?:left|unrelated),?\s+because\b|\bfixed\b/i;
const restatesItem = (it, line) => {
  const lw = words(it.lead ?? leadOf(it.text));
  const ws = new Set(words(line));
  if (lw.length >= 2 && lw.filter((w) => ws.has(w)).length / lw.length >= 2 / 3) return true;
  return ANSWER_RE.test(line) && it.tokens.some((t) => mentions(line, t));
};

/**
 * A sentence that states a standing rule: never, always, only when, must not. Narrow on purpose: the
 * rule lines are shown to the agent after the build, and every extra one costs reading time.
 */
const RULE_RE = /\b(?:never|always|only (?:when|if|for|to)|must not|no longer)\b/i;

/** The rule sentences of a doc, with their line numbers. A long bullet is split into its sentences. */
export function ruleSentences(md) {
  const out = [];
  let fence = false;
  String(md ?? '').split(/\r?\n/).forEach((line, i) => {
    if (FENCE_RE.test(line)) fence = !fence;
    if (fence) return;
    for (const s of line.replace(BULLET_RE, '').split(/(?<=[.;])\s+(?=[A-Z*`(])/))
      if (RULE_RE.test(s)) out.push({ line: i + 1, text: s.replace(/\*\*/g, '').trim() });
  });
  return out;
}

/**
 * The instruction files (AGENTS.md, CLAUDE.md) that govern the changed files: those in a changed
 * file's folder or a folder above it, but not the top level, which every session reads already.
 * Paths are from the git top level.
 */
export function governingDocs(files, docPaths) {
  const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
  const dirs = new Set();
  for (const f of files) for (let d = dirOf(f); d; d = dirOf(d)) dirs.add(d);
  return docPaths.filter((p) => /(^|\/)(AGENTS|CLAUDE)\.md$/.test(p) && dirs.has(dirOf(p)));
}
