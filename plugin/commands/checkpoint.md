---
name: sig:checkpoint
description: "Save where this session stands so the next one can carry on: what was decided, approved and not approved, done, untested, and the next step, with the facts from git. Works in any git repository."
args: ""
---

# `/sig:checkpoint`: save your place

## 1. Write the fields

From this conversation, not from memory of other work. Ask the person only if you cannot tell whether
they approved something. Short lines, with real file and branch names. Write "none" where there is
none; a blank field is refused.

- **Decided**: choices made, each with its reason.
- **Approved**: what the person said yes to, in their words.
- **Not approved**: what they refused or limited, or have not answered.
- **Done**, and **Untested**: what was built, and what of it was never run.
- **Open questions**: what is unsettled, and who can answer it.
- **Next step**: the first thing the next session should do.

## 2. Save

```bash
node "${CLAUDE_PLUGIN_ROOT}/tools/lib/checkpoint.js" save <<'CHECKPOINT'
Decided: …
Approved: …
Not approved: …
Done: …
Untested: …
Open questions: …
Next step: …
CHECKPOINT
```

If it refuses, do what it says. Only the person can say to keep something that looks like a secret.

## 3. Tell the person

Show the fields as saved and the facts it printed, and say if work is uncommitted or not pushed. The next
session here is shown the checkpoint when it starts, so they can `/clear` now. It is put away once picked
up, so a decision or question the project must keep also goes in its records (its backlog item,
`DECISIONS.md`); offer that.
