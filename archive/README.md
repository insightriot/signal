# Archive — not part of Signal

Files here were taken out of Signal on purpose during the 2026-10-26 course correction
(`.planning/COURSE-CORRECTION.md`). Nothing here is loaded, run, or current.

- `commands/` — slash commands removed from the plugin. Brett will review them once the cleanup is
  done; each either comes back (moved into `plugin/commands/` by a PR that says why) or stays here.
- `tests/` — tests whose only subject was an archived command or doc, or the old wording of a
  rewritten one. They do not run.
- `plugin/tools/lib/`, `plugin/references/` and `tools/` — library modules that nothing shipped
  loads any more, and the maintainer scripts that only fed them (step 3 of `.planning/SLIM-SIGNAL.md`,
  2026-12-06). This includes the whole adherence harness; its log is
  `.planning/archive/ADHERENCE-LOG.md`.
- `docs/` — the launch post, demo script and tester brief written for the calibration-and-phases
  product (archived 2026-12-06, when the README moved to `/sig:build`).

**For agents:** do not read, cite, or edit anything here unless Brett asks, or you are tracing why a
line elsewhere exists. Never treat it as how Signal works now.
