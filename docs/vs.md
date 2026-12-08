# When to use Signal, and when not to

Signal is being cut down to one command, `/sig:build`. This page says what that is good for, and when
plain Claude Code or another tool is the better choice. The measurements are in
[`.planning/SLIM-SIGNAL.md`](../.planning/SLIM-SIGNAL.md).

## What was measured

Signal was tested against plain Claude Code on a real project:

- **Building:** plain Claude Code built as well as Signal's six-phase workflow, about 4x faster, at
  under a third of the cost, with no one needing to step in.
- **Records:** two popular record-keeping tools (Beads, Backlog.md) did no better than plain `.md`
  files.
- **The failure every setup shared:** the agent did not look at the known open problems before
  building on top of them, and it named limits in its final message without filing them anywhere the
  next build would find them.

## Use plain Claude Code when…

…you want something built and you don't keep a backlog the next session has to rely on. For building
alone, nothing Signal adds made the code better, and the six-phase workflow made it slower and dearer.

## Use Signal (`/sig:build`) when…

…a project is worked on over many sessions from a backlog, and what one build leaves open has to reach
the next one. `/sig:build`:

- puts the open problems beside an item in front of the agent before it builds, and has it fix or
  answer each one;
- agrees the size of the job with you before any code (as asked, deeper, or the goal behind it);
- checks at the end that every limit the agent named was filed as an item, and sends it back once if
  not.

`/sig:sprint` does the sizing for several items in one sitting, then builds them one after another
with nobody watching, each through `/sig:build`, keeping each only when its tests pass. It is new and
has not yet had its real-use check on the test project.

Those are hooks, so they run whether or not the agent remembers to. In the test runs, every build with them
filed its limits as items (none did without them), and builds acted on more of the open items, though
not reliably all of them. See the [README](../README.md#what-sigbuild-does)
for the full steps.

## Don't start on the six-phase workflow

`/sig:calibrate`, the rigor tiers and the phase commands (`/sig:discuss` to `/sig:ship`) still ship
for one project in production, but they are frozen and due to be archived. The measurements above are
why.

## Other tools worth knowing

Signal began as a synthesis of these, and they remain good at what they do:

- **[GSD](https://github.com/gsd-build/get-shit-done):** runs a planned piece of work as parallel
  agents, with file-based `.planning/` state. Signal's original execution layer.
- **[Agent Skills](https://github.com/addyosmani/agent-skills):** on-demand skills for review,
  security and simplification. Signal's original quality layer.
- **[superpowers](https://github.com/obra/superpowers):** strict gates and test-first discipline,
  for an agent that cuts corners.
- **[planning-with-files](https://github.com/OthmanAdi/planning-with-files):** a plan, findings and
  progress file kept up by hooks, for long sessions without a multi-phase workflow.
- **[mattpocock/skills](https://github.com/mattpocock/skills):** small, separate skills for the
  common ways agents go wrong: interviewing you until the decisions are settled, test-first work,
  codebase design. Read, not yet measured against Signal; plain Claude Code with these skills is
  likely the stronger thing for Signal to beat.
