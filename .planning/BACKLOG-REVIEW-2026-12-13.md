# Backlog review — 2026-12-13

What to work on next in Signal, read from its own `.planning/` corpus.

**This changes nothing on its own.** It proposes; you pick. Nothing in `.planning/` was modified, no row was struck, and nothing was added to the decision queue.

The priorities are a **judgment**, made by the agent that ran this command from a digest of this project's documents. Another run over the same files can propose different ones. What is checked is that each one cites lines that exist and covers rows and bugs that are live.

*Produced `via /sig:advise`.*

## Corpus read

**Read:** work records (backlog rows) · work records (bugs) · milestone rows · other branches — the work store is on, so BACKLOG.md and BUGS.md, its views, were not opened.

**Consulted by the row inputs:** `BACKLOG.md`.

**Read, not consulted:** `BUGS.md` — read from the work records for the covers; the row inputs run no discharge check on a work store; `milestone rows` — kept because it is cheap and is the natural home for a future "already sequenced into an open Epic" input; no ranking input reads it; `other branches` — not ranked — no Epic is open on another branch.

**Could not read:**

- **STATE/closure** — no .planning/STATE.md — the current unit is unknown

Everything below is read from the sources that WERE readable. It is not a complete picture of this project, and the list above is why.

**Digest read** (re-read when this file was written): open Epics · bugs · backlog · open questions · inbox.

**Digest could not read:**

- **vision** — no PROJECT.md in .planning/ or at the root — this project states no vision here
- **milestone** — no MILESTONE-*.md — this project tracks no milestones here
- **retrospectives** — no *-RETROSPECTIVE.md yet — nothing has been looked back on

**Digest cut to fit:** open questions: 10 of 12 shown.

**Digest note:** 1 backlog row(s) dropped (discharged, self-declared not live, or folded) are not offered here — they cannot be covered, and the advisory lists them under Dropped.

## Open on other branches

1 unmerged branch(es) carry a `STATE.md` with no Epic id, so they could not be compared: `worktree-dogfood-status`.

## Citation rule

Every claim below ends with a citation. A work item is cited by its own record file, which had to exist; any other citation names a repo-root-relative path and line, and the line had to be inside the file. Each one was resolved against disk before this file was written. A citation that did not resolve fails the run, and this file would not exist. What that does NOT check is whether the cited file or line says what the claim says it says.

## Priorities — 4

### 1. Get one real item from the backlog to done on the test project, with /sig:build or /sig:sprint

**Why:** No item has ever closed with a Built: line there, and that is the check the plan sets for every remaining step. A sprint cannot start there today: Signal's own untracked .planning/TEST-RUN.json counts as uncommitted changes (reproduced in a throwaway repository). An item left at Stopped: whose work was merged later also stays open for good, with nothing to point it out. — evidence: `.planning/SLIM-SIGNAL.md:197`, `.planning/SLIM-SIGNAL.md:238`, `plugin/tools/lib/sprint.js:357`, `plugin/tools/lib/sprint.js:184`, `plugin/hooks/check-commit-test-run.js:87`, `plugin/commands/build.md:44`, `CHANGELOG.md:32`

Covers:

- **a sprint ignores .planning/TEST-RUN.json, both at the start and when it decides whether to keep an attempt** — unfiled: not in the corpus yet, so there is no line to cite.
- **/sig:build points out an item whose last line is Stopped: although its work has since reached the main branch** — unfiled: not in the corpus yet, so there is no line to cite.
- **/sig:sprint builds bugs from BUGS.md, as /sig:build does since 0.1.61** — unfiled: not in the corpus yet, so there is no line to cite.
- **the person runs a first sprint of two small items on the test project and says whether the Built: lines are right** — unfiled: not in the corpus yet, so there is no line to cite.

### 2. Move work items to GitHub Issues, or drop that decision, before more is built on the files

**Why:** The plan says ideas, bugs and the backlog move to GitHub Issues, but the last three releases built filing, building and crossing off on BACKLOG.md and BUGS.md. Each further piece that reads those files adds to what a move would redo. Settle it first: move now, or record that the files stay. — evidence: `.planning/SLIM-SIGNAL.md:241`, `.planning/SLIM-SIGNAL.md:245`, `.planning/SLIM-SIGNAL.md:247`, `CHANGELOG.md:17`

**Comes after:** priority 1 (Get one real item from the backlog to done on the test project, with /sig:build or /sig:sprint).

Covers:

- **`SIG-262`** advise cannot see a backlog kept in GitHub Issues — open bug. — evidence: `.planning/work/items/00/SIG-262.json`
- **read and file work items in GitHub Issues by script, in /sig:add, /sig:build and /sig:sprint** — unfiled: not in the corpus yet, so there is no line to cite.
- **a merged pull request that closes the issue takes the place of the cross-off on main** — unfiled: not in the corpus yet, so there is no line to cite.

### 3. One "where we are" page with a ranked backlog, in place of /sig:status and /sig:resume

**Why:** Someone opening a project should see in one screen what is built and waiting, what is stopped and why, and what matters most next. Today that takes two commands of about 290 lines each, written for the six-phase flow, and nothing orders the backlog by real impact. — evidence: `.planning/SLIM-SIGNAL.md:236`, `.planning/SLIM-SIGNAL.md:237`, `.planning/SLIM-SIGNAL.md:161`, `plugin/commands/status.md:1`, `plugin/commands/resume.md:1`

**Comes after:** priority 1 (Get one real item from the backlog to done on the test project, with /sig:build or /sig:sprint), priority 2 (Move work items to GitHub Issues, or drop that decision, before more is built on the files).

Covers:

- **`/sig:report` + `/sig:orient` (co-ship)** — backlog row. — evidence: `.planning/work/items/00/SIG-215.json`
- **rank the backlog by impact on real users, with the reason written beside each item** — unfiled: not in the corpus yet, so there is no line to cite.

### 4. A codebase page generated from the code

**Why:** Accurate, easy-to-find docs on the codebase is one of the three goals, and nothing in the cut-down Signal serves it yet. A page built by script from the code can be regenerated and checked, where one written freehand goes stale. It does not depend on where work items live. — evidence: `.planning/SLIM-SIGNAL.md:190`, `.planning/SLIM-SIGNAL.md:235`, `plugin/commands/init.md:1`

**Comes after:** priority 1 (Get one real item from the backlog to done on the test project, with /sig:build or /sig:sprint).

Covers:

- **one generated codebase page, built from the /sig:init scanners, that a command can regenerate** — unfiled: not in the corpus yet, so there is no line to cite.

## Appendix — every live row — 68

**Not ranked.** Every live row appears exactly once: under the priority that covers it, or in the list after, in item-ID order. Age is not an input. A row here was looked at, which is a different thing from a row nobody considered — the list is complete, not curated.

### Under priority 3 — One "where we are" page with a ranked backlog, in place of /sig:status and /sig:resume

- **`/sig:report` + `/sig:orient` (co-ship)** — evidence: `.planning/work/items/00/SIG-215.json`

### Not covered by a priority — 67, in item-ID order

- **Whole-population deny assertion — the shape B81 needs** — evidence: `.planning/work/items/00/SIG-129.json`
- **More places Jev can decide — where code cannot, and only after measuring · **roadmap** · medium · *filed 2026-09-26 from `M6.E3` EXECUTE*** — evidence: `.planning/work/items/00/SIG-149.json`
- **A stated ladder: convention → lint, with a grandfather list · **roadmap** · medium · **filed 2026-09-01**** — evidence: `.planning/work/items/00/SIG-153.json`
- **`/sig:sweep` has no inbound-link check — find orphaned documents · **hygiene** · small · **filed 2026-09-01**** — evidence: `.planning/work/items/00/SIG-154.json`
- **Retrieval over the heading tree, instead of reading whole files · **roadmap** · medium · **filed 2026-09-01**** — evidence: `.planning/work/items/00/SIG-155.json`
- **`.planning/` layout as a runtime-read schema doc · **roadmap** · medium · **filed 2026-09-01**** — evidence: `.planning/work/items/00/SIG-156.json`
- **Cross-references become links, so a walker can check them · **hygiene** · small · **filed 2026-09-01**** — evidence: `.planning/work/items/00/SIG-158.json`
- **Doc↔code symbol contract, generalized past `drive.md` · **roadmap** · medium · **filed 2026-09-01**** — evidence: `.planning/work/items/00/SIG-159.json`
- **Per-file documentation budgets · **hygiene** · small · **filed 2026-09-01**** — evidence: `.planning/work/items/00/SIG-160.json`
- **The row that doesn't know what the platform already does · **roadmap** · small · **filed 2026-08-25**** — evidence: `.planning/work/items/00/SIG-164.json`
- **Adopt prose's "actually fine" rule into Signal's own reports · **hygiene** · small** — evidence: `.planning/work/items/00/SIG-168.json`
- **Re-aim on "the unreached mechanism" — the class behind `B87`–`B90` · **roadmap** · medium** — it names a gate that has not fired. — evidence: `.planning/work/items/00/SIG-169.json`
- **The entry price for *any* Phase A autonomy work: `B73`–`B76` · **agreed 2026-08-08**** — evidence: `.planning/work/items/00/SIG-173.json`
- **Trajectory scoring — score whole runs, not single instructions · **roadmap** · medium · **UNPARKED 2026-08-10**** — its written trigger has fired. — evidence: `.planning/work/items/00/SIG-174.json`
- **The dry-run gate, written down as a pattern · **hygiene** · small** — evidence: `.planning/work/items/00/SIG-178.json`
- **Resume-time retro nudge · **hygiene** · small** — evidence: `.planning/work/items/00/SIG-179.json`
- **Map drift-guard · **hygiene** · small** — evidence: `.planning/work/items/00/SIG-180.json`
- **Config-drift hazard check before shipping · **roadmap** · medium** — evidence: `.planning/work/items/00/SIG-181.json`
- **The contradiction sweep's live residual · **hygiene** · medium** — evidence: `.planning/work/items/00/SIG-183.json`
- **Loop engineering — split attention from rigor · **roadmap** · large · **M6**** — evidence: `.planning/work/items/00/SIG-185.json`
- **M5.E20 — The other two shapes of "shipped but never run" *(renumbered from `M5.E16`, 2026-08-09)*** — evidence: `.planning/work/items/00/SIG-192.json`
- **Add a "first use" step to `/sig:plan`** — evidence: `.planning/work/items/00/SIG-196.json`
- **M5.E12 — Project-facing currency** — evidence: `.planning/work/items/00/SIG-198.json`
- **M5.E14 — Obligation tracker integration (single home for open/closed work)** — evidence: `.planning/work/items/00/SIG-199.json`
- **Traversal-artifact decision spike** — evidence: `.planning/work/items/00/SIG-202.json`
- **`/sig:sweep --docs / --code` — periodic hygiene sweep — **⚠ PARTIALLY SHIPPED (v0.1.11, M5.E6, 2026-07-25)**** — evidence: `.planning/work/items/00/SIG-205.json`
- **Passive `OBSERVATIONS.md` capture** — evidence: `.planning/work/items/00/SIG-206.json`
- **Retro *replay* into the next Epic's DISCUSS/PLAN — **KEPT, re-homed**** — evidence: `.planning/work/items/00/SIG-211.json`
- **Cross-Epic pattern detection — **KEPT, absorbed into M5.E11**** — evidence: `.planning/work/items/00/SIG-212.json`
- **Slash-command testing harness (A5)** — evidence: `.planning/work/items/00/SIG-214.json`
- **`/sig:audit` — engineering-readiness scorecard** — evidence: `.planning/work/items/00/SIG-216.json`
- **Status-line breadcrumb** — evidence: `.planning/work/items/00/SIG-217.json`
- **Pre-scoped DISCUSS agenda** — evidence: `.planning/work/items/00/SIG-218.json`
- **`/sig:goal` wrapper** — evidence: `.planning/work/items/00/SIG-219.json`
- **Option C — concern weighting** — evidence: `.planning/work/items/00/SIG-220.json`
- **Audience-technicality dial** — evidence: `.planning/work/items/00/SIG-221.json`
- **Multi-feature lifecycle remainder** — evidence: `.planning/work/items/00/SIG-222.json`
- **Tier-count validation** — evidence: `.planning/work/items/00/SIG-223.json`
- **CLAUDE.md version headline: derive at release, check as backstop** — evidence: `.planning/work/items/00/SIG-231.json`
- **Nothing compares the tier a decision states with the tier the phase commands read** — evidence: `.planning/work/items/00/SIG-232.json`
- ****Dedicated test-sandbox project for Signal QA.** A commi...** — evidence: `.planning/work/items/00/SIG-233.json`
- **Behavioral evals as a second measurement shape (eve factory)** — evidence: `.planning/work/items/00/SIG-234.json`
- **/sig:permissions principle — authority from outside the model input surface** — it names a gate that has not fired. — evidence: `.planning/work/items/00/SIG-235.json`
- **Prior art for the attention axis — an unattended principal that parks** — evidence: `.planning/work/items/00/SIG-236.json`
- **A hard size bound on the curated memory document** — evidence: `.planning/work/items/00/SIG-237.json`
- **ship.md §6.8 omits closeEpic's sensitive-data abort outcome** — evidence: `.planning/work/items/00/SIG-250.json`
- **anti-rationalization-forms.md repeats its Discipline section; commands/add.md is listed three times** — evidence: `.planning/work/items/00/SIG-256.json`
- **advise records one pick, but people choose an order** — evidence: `.planning/work/items/00/SIG-263.json`
- **/sig:docs-migrate --work-store: support corpus project 2 list shapes (prose roadmap backlog, long write-ups with status in the text)** — evidence: `.planning/work/items/00/SIG-290.json`
- **Jev second opinion on migrated closes (flag-only) — build only if a migrated close proves wrong** — evidence: `.planning/work/items/00/SIG-291.json`
- **GIT_FAILED says "run the confirm again" where the branch gate uses it** — evidence: `.planning/work/items/00/SIG-315.json`
- **git-env.js: GIT_FAILED JSDoc splits dotGitAtOrAbove from its comment** — evidence: `.planning/work/items/00/SIG-316.json`
- **checkClosedProofs repeats a hand-confirm's typed git_reason as fact** — evidence: `.planning/work/items/00/SIG-322.json`
- **runSweep takes no clock, so any sweep test over dated fixtures drifts with the calendar** — evidence: `.planning/work/items/00/SIG-328.json`
- **Move two grandfathered scale tests from npm test to the perf run** — evidence: `.planning/work/items/00/SIG-329.json`
- **parent-run.js: harden against a hostile base commit or working tree** — evidence: `.planning/work/items/00/SIG-331.json`
- **parent-run.js: vitest-only, PERF_TESTS files never provable, no green HEAD run** — evidence: `.planning/work/items/00/SIG-332.json`
- **review.md / verify.md: say what happens when recordPass throws, and at SKETCH** — evidence: `.planning/work/items/00/SIG-333.json`
- **AC3.3 EXECUTE half: nothing reads a PROGRESS entry's parent-run line** — evidence: `.planning/work/items/00/SIG-334.json`
- **Timing-budget guard: reach, the branch-commit pin, and no allowed fix for a false match** — evidence: `.planning/work/items/00/SIG-338.json`
- **M6.E17 test gaps: rules that survive their own deletion** — evidence: `.planning/work/items/00/SIG-339.json`
- **M6.E17 code nits: undefined finding IDs in comments, stale @returns, template H1** — evidence: `.planning/work/items/00/SIG-340.json`
- **parent-run.js: worktree cleanup leaves its own entry while one of yours is missing, and other limits** — evidence: `.planning/work/items/00/SIG-341.json`
- **EXECUTE side of the parent run: brief wording, PROGRESS template, base commit, non-vitest projects** — evidence: `.planning/work/items/00/SIG-345.json`
- **SIG-344 residue: review-rounds wording and doc nits from M6.E17 REVIEW passes 3–5** — evidence: `.planning/work/items/00/SIG-356.json`
- **SIG-342 residue: markRunEnded / run-boundary edges left after M6.E18** — evidence: `.planning/work/items/00/SIG-357.json`
- **Cut a release: nothing since 0.1.53 has reached a user** — evidence: `.planning/work/items/00/SIG-379.json`

### Dropped — 1

- **Context-discipline hooks — **parked, all three, with triggers**** — Dropped by the **self-declared** input — the row's own heading says `parked`, so it is not actionable work. — evidence: `.planning/work/items/00/SIG-228.json`

## Picked by you

**Priority 1 — Get one real item from the backlog to done on the test project, with /sig:build or /sig:sprint**, picked on 2026-12-13 by Brett.
