---
name: sig:sprint
description: "Size several backlog items or bugs with the person in one sitting, then hand them a command that builds them one after another, unattended, each in a fresh session that ends in passing tests and a Built: line."
args: "[item titles, or nothing to choose from the backlog]"
---

# `/sig:sprint`: size several items now, build them unattended later

Items: **$ARGUMENTS**

This session only sizes; it builds nothing.

## 1. Choose the items

If none are named, list the open items in `.planning/BACKLOG.md` and bugs in `.planning/BUGS.md`
with no `Picked:` or `Built:` line, in file order, ask the person which go in this sprint, and stop.

## 2. Size each one

For each item, in order, run (the empty session id keeps the end-of-build check out of this
session, which builds nothing):

```bash
CLAUDE_CODE_SESSION_ID= node "${CLAUDE_PLUGIN_ROOT}/hooks/start-build.js" "<full item title>"
```

Do what it prints for sizing: decide each open problem it shows, and write the sizes into the item.
Do not edit code. When every item has its sizes, commit, then ask the person to pick a size for each,
in one message, and stop. When they answer, add each `Picked:` line with that size's `Files:` and
`Checks:` under it, as start-build.js describes, and commit.

## 3. Hand over the run

Run `echo "${CLAUDE_PLUGIN_ROOT}"` and give the person this command, with that folder written in and
the titles in the order they want them built:

```bash
node "<folder>/tools/lib/sprint.js" "<title 1>" "<title 2>"
```

Tell them, in these words or plainer:

- Run it in a terminal in the project folder, not inside Claude Code: it starts its own sessions.
- It makes a new branch, `sprint/<date>`. It never pushes or merges, and tells each session not to.
- Each item gets a fresh Claude Code session running `/sig:build`, in the `auto` permission mode.
  The item is kept only if it gets a new `Built:` line, everything is committed, and the project's
  tests pass when the script runs them; it is crossed off once the branch is merged. Otherwise
  that attempt is thrown away and retried, twice. Then the item gets a `Stopped:` line and the sprint
  moves on.
- It spends money unattended. `--budget-usd <amount>` caps each session, `--minutes <n>` stops one
  that runs long (default 60), `--max-items <n>` caps the count.
- If it is interrupted, run the same command again. If the unfinished item left work behind, it lists
  it and throws it away only when run with `--discard-interrupted`.
- It ends by printing each item as built or stopped, with its time, cost and commit.
