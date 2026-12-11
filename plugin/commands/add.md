---
name: sig:add
description: "File new work where /sig:build and /sig:sprint will find it: an open item in .planning/BACKLOG.md (--bug: BUGS.md, --question: OPEN-QUESTIONS.md), in the right section, in the person's words, checked and committed. Projects on the work store keep the classic capture."
args: "[--bug | --question] [what the person wants, in their words]"
---

# `/sig:add`: file new work

What to file: **$ARGUMENTS**

A script does the writing and every check; you choose the title and the section. Run it from the
project folder. It is `node "${CLAUDE_PLUGIN_ROOT}/tools/lib/backlog-add.js"`, written `add.js` below.

## 1. Which `/sig:add`

Run `add.js mode`. If it says `mode store` or `mode inbox`, follow
`${CLAUDE_PLUGIN_ROOT}/references/add-classic.md` instead of this page, and stop here.

## 2. The words

The words above are what to file. `--bug` files a bug, `--question` an open question; with neither it
is backlog work. If there are no words, ask the person what they want filed, in one question, and stop
for the answer. File the person's words as they gave them. Do not reword, shorten or add to them.

If the words hold more than one piece of work, file each as its own item, with the words about it.
Ask the person first if the split is not plain.

## 3. Title and section

Run `add.js sections` (with `--bug` or `--question` if given). It lists the file's `## ` sections and
their open items.

- **Title:** one line saying what is wanted, as the person would say it, such as "Export reports as
  CSV files". It is how `/sig:build` finds the item again.
- **Section:** the one whose open items this sits with. `/sig:build` shows an item's section beside it
  before building, so the right section is what puts related work in front of the agent. If none
  fits, name a new one after an area of the product and pass `--new-section`. If the bug listing
  says BUGS.md has no sections, leave the `Section:` line out.
- **Same work in other words:** the script catches a repeat only when the words match. Read the open
  items listed; if one may be the same work said differently, ask the person before filing, and stop.
  If it is the same, add their words to that entry with `append` (below) instead.

## 4. File it

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/lib/backlog-add.js" add <<'SIGNAL_END_OF_WORDS'
Title: <title>
Section: <section>

<the person's words, exactly>
SIGNAL_END_OF_WORDS
```

Write it exactly this way: the title, section and words go inside the quoted block, never as
arguments, so the shell runs nothing in them. Add `--bug`, `--question` or `--new-section` after
`add`. If it says **Not filed**, do what it says:

- **Already open:** if the person's words say something new, add them to that entry:
  `add.js append` with the same quoted block, its `Title:` line naming that entry and no `Section:`.
- **Looks close:** ask the person whether it is one of the entries listed. Only if they say it is new,
  run again with `--not-a-duplicate`.
- **Secrets:** show the person each one and ask whether to keep it. Run again with `--keep-sensitive`
  only if they say keep. Never remove words on their behalf.
- **Title or section:** fix what it names and run again.

## 5. Tell the person

Say what was filed, where and under which section, from the script's last line. Backlog work is not
sized yet: say `/sig:build "<title>"` or `/sig:sprint` sizes it with them. For a bug or a question, do
not offer `/sig:build`: it reads only BACKLOG.md. Build nothing.
