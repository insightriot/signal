# Signal

> A Claude Code plugin that makes the agent deal with the known problems before it builds, agree the size of the job with you, and file what it leaves unfinished where the next build will find it.

Signal is being cut down to a small core, and `/sig:build` is that core. The plan, and the measurements behind it, are in [`.planning/SLIM-SIGNAL.md`](.planning/SLIM-SIGNAL.md). The older six-phase workflow still ships but is frozen: see [Older commands](#older-commands-frozen).

## Why

Signal was tested against plain Claude Code on a real project:

- **Building:** plain Claude Code built as well as Signal's six-phase workflow, about 4x faster, at under a third of the cost.
- **Records:** two popular record-keeping tools did no better than plain `.md` files.
- **The failure every setup shared, Signal included:** the agent did not look at the known open problems before building on top of them, and it named limits in its final message without filing them anywhere the next build would find them.

So Signal no longer tries to run the build process or own a records store. It does the part plain Claude Code does not: it shapes the work with you up front, and it makes the records get read before a build and written after it.

## What `/sig:build` does

Run `/sig:build <a few words from a backlog item or bug>` in a project that has `.planning/BACKLOG.md`. Bugs in `.planning/BUGS.md` are built the same way.

1. **Finds the item.** If nothing matches, the agent files it as a new item, in your words, and starts again. If several match, it asks which.
2. **Shows the open problems beside it.** The other items in the same backlog section, and the open bugs that name files the section names, are put in front of the agent before it reads anything. It fixes each one or says why it is leaving it.
3. **Sizes the job with you.** An item with no agreed scope gets up to three sizes, one recommended: *as asked*; *deeper*, the same feature done as a top professional would; and *higher*, the goal behind the request. Each lists its checks and the files it expects to touch. A size too big for one session lists the slices it would split into; only the first is built now, and the rest are filed as their own items. The agent stops for your pick.
4. **Builds inside the size you picked**, writing each check as a test before the code. New ideas that come up during the build are filed, not built.
5. **Leaves the record.** The item gets a `Built:` line saying what was built and why, with the commit. Every limit or follow-up becomes its own open item. If the work stops early, the item stays open with a `Stopped:` line.
   The item is crossed off only once its work is on your main branch. At the start of each `/sig:build`, Signal fetches your remote's main branch. It crosses off each built item whose `Built:` line is in the same file (`BACKLOG.md` or `BUGS.md`) there, whether the pull request was merged, squashed or rebased. Built work that was never merged stays open. Signal can't see a deploy, so the main branch is as far as it checks. A project with no remote uses its local `main`. The cross-off is a commit on the branch you are on, never pushed: on a local `main` it puts that branch one commit ahead of your remote. `node <plugin>/tools/lib/confirm-built.js` lists what is built and still waiting.
6. **Checks the record at the end.** If the agent's final message names limits that were not filed, it is sent back once to file them. It is also shown the "never / always / only when" rules in the `AGENTS.md` and `CLAUDE.md` files of the folders it changed, and asked which ones its change affects.

Steps 2 and 6 are hooks: they run as code, not as instructions the agent may skip.

## Install

### Requirements & compatibility

| Component | Notes |
|---|---|
| **Node.js 22+** | ESM, no native modules |
| **Claude Code 2.1.141+** | That release shipped the `CLAUDE_CODE_PLUGIN_PREFER_HTTPS` env var used by the troubleshooting workaround below |
| **Operating system** | Verified on macOS; Linux/WSL untested. See [`docs/install-verification.md`](./docs/install-verification.md) |
| **Git 2.38+** | `.planning/` must be in a git repository |

### Via the Claude Code plugin marketplace

Walkthrough with copyable steps: **[signal.insightriot.com/install](https://signal.insightriot.com/install)** ([source](./docs/map/install/index.html)). Or run:

```
/plugin marketplace add https://signal.insightriot.com/install/marketplace.json
/plugin install sig@signal
/reload-plugins
```

Signal's `/sig:*` commands should then autocomplete.

> **Installed before v0.1.26?** `/plugin marketplace add insightriot/signal` still works, but it clones this whole repository on every refresh, where the address above fetches a single file. Switching takes **three** commands, and the first uninstalls the plugin: `/plugin marketplace remove signal`, then the `add` line above, then `/plugin install sig@signal`. `add` alone does **not** bring it back, so run all three together. Your settings and your projects are untouched. You do **not** need to delete anything under `~/.claude/plugins/cache/`; old versions are swept automatically.

#### Troubleshooting install

If `/plugin install` fails with `Permission denied (publickey)` or `Could not read from remote repository`, your machine has a non-default SSH config and Claude Code's plugin loader is reaching for SSH. Two fixes:

1. **Prefer HTTPS** (Claude Code 2.1.141+):
   ```bash
   export CLAUDE_CODE_PLUGIN_PREFER_HTTPS=1
   ```
   Then retry the install.

2. **Or install from a local clone:**
   ```bash
   GIT_CONFIG_GLOBAL=/dev/null git clone https://github.com/InsightRiot/signal ~/signal
   ```
   Then in Claude Code: `/plugin marketplace add ~/signal` → `/plugin install sig@signal`.

For other install symptoms, see [`docs/install-troubleshooting.md`](./docs/install-troubleshooting.md). For older installations, [choose the upgrade guide for your project](MAP.md#install-or-upgrade).

### From source

```bash
git clone https://github.com/InsightRiot/signal
cd signal
npm install
node tools/validate-plugin.js   # should report all checks green
npm test                        # the full suite should pass
```

Then load the `plugin/` folder in Claude Code (`claude --plugin-dir ./plugin`, or settings → plugins → load from path). Command files refer to `${CLAUDE_PLUGIN_ROOT}`, which Claude Code sets for an installed plugin; when developing, set it yourself: `export CLAUDE_PLUGIN_ROOT="$(pwd)/plugin"`.

## Your first build

In a project that is a git repository, create `.planning/BACKLOG.md`:

```markdown
# Backlog

## Export

### Export the report as CSV
Users want to open the monthly report in a spreadsheet.
```

Commit it, then in Claude Code:

```
/sig:build export the report as CSV
```

The agent shows you the open problems it found, proposes sizes, and waits for your pick. When it finishes, the item has a `Built:` line under it, and any limits are new open items in the same file. Once that work is merged into main, the next `/sig:build` crosses it off: `### ~~Export the report as CSV~~ · **DONE — <date>**`. If a build stopped partway (a `Stopped:` line) and its branch was merged anyway, `/sig:build` points the item out so you can say whether it is finished; it never closes one itself.

## A sprint: several items, unattended

`/sig:sprint` sizes several backlog items or bugs with you in one sitting and builds nothing. It ends by giving you one command to run in a terminal. That command builds the items one after another, each in a fresh Claude Code session running `/sig:build`, on a new `sprint/<date>` branch:

- An item is kept only if it gets a new `Built:` line, everything is committed, and your tests pass when the script runs them itself. Signal's end-of-build check runs on each one too. Kept items stay open until the sprint branch is merged into main; the next `/sig:build` or sprint crosses them off.
- An attempt that fails is thrown away and retried, twice. After that the item gets a `Stopped:` line saying why, and the sprint moves on.
- It refuses to start with uncommitted changes (Signal's own `.planning/TEST-RUN.json` aside) or failing tests. The script never pushes or merges, tells each session not to, and fails an attempt whose session leaves the sprint branch. Running the command again after an interruption carries on; if the unfinished item left work behind, it lists it and throws it away only when told `--discard-interrupted`.
- The sessions run in Claude Code's `auto` permission mode and spend money with nobody watching: `--budget-usd`, `--minutes` and `--max-items` cap that.

At the end it prints each item as built or stopped, with its time, cost and commit.

## Save your place

`/sig:checkpoint` saves where a session stands, in any git repository: what was decided, what you approved and did not approve, what is done, what is untested, and the next step. Signal adds the facts from git: the branch, the last commit, uncommitted files, whether it is pushed. A field left blank is refused, and so is anything that looks like a secret unless you say to keep it.

The next session is shown it when it starts, with what has happened to the branch since: commits added, merged, or gone. When you carry on with it, it is put away. `/sig:resume` shows it at any time. It is kept inside the repository's git folder on your machine, one per branch, and is never committed or pushed.

When Claude Code is about to replace a long conversation with a summary, Signal asks the summary to keep those same fields. That needs no command; it happens in any project with a `.planning/` folder.

## Records

Plain `.md` files in `.planning/`, kept in git:

- **`BACKLOG.md`**: `## ` sections, each item a `### <title>` with a short description of what is wanted and why. Built items keep their `Built:` line; once that work is on main they are struck through and dated, and stay in the file.
- **`BUGS.md`**: bugs, in the same shape, or each bug its own `## ` heading with a `**Status:**` line (the shape the older `/sig:add --bug` wrote). A bug of that kind is finished when its Status says fixed or dismissed; once a built one is on main, Signal rewrites its Status to `fixed <date>`, keeping what it said before.

`/sig:add "…"` files new work as an open item in `BACKLOG.md`, in your words, under the section it belongs to, and commits it, so `/sig:build` and `/sig:sprint` can find it. It refuses an item that is already open and asks about one that looks close (`--bug "…"` files it to `BUGS.md`).

**Keep `.planning/` in git; do not add it to `.gitignore`.** It is the project's memory: what was built, why, and what was left open.

Planned: work items move to the project's GitHub Issues ([plan](.planning/SLIM-SIGNAL.md#the-cut-down-step-by-step-steps-1-to-3-agreed-2026-11-24)).

## Older commands (frozen)

These still ship because a project in production runs on them. They get crash fixes only and no new features, and they are due to be archived once that project moves to `/sig:build`. New projects should not start on them.

| Commands | What they are |
|---|---|
| `/sig:calibrate`, `/sig:escalate` | Sort a project into a rigor tier (SKETCH / FEATURE / SPIKE / FULL) |
| `/sig:discuss`, `/sig:plan`, `/sig:execute`, `/sig:verify`, `/sig:review`, `/sig:ship` | The six-phase workflow. `/sig:plan` first drains the captured-ideas inbox (`ISSUES-INBOX.md`, or the older `FUTURE-IDEAS.md`) |
| `/sig:new-project`, `/sig:init` | Start a phase-workflow project, new or on an existing codebase |
| `/sig:drive` | Run the phases without stopping at every gate |
| `/sig:status`, `/sig:resume` | Where a phase-workflow project stands (`/sig:resume` also picks up a checkpoint, in any project) |
| `/sig:advise` | Propose priorities from a project's `.planning/` docs |
| `/sig:item` | The JSON work-item store |
| `/sig:docs-migrate`, `/sig:docs-index`, `/sig:docs-sweep`, `/sig:docs-archive` | Maintain a phase-workflow project's `.planning/` docs |

Each command's own file in [`plugin/commands/`](plugin/commands/) describes it in full, and **[signal.insightriot.com](https://signal.insightriot.com)** ([source](./docs/map/index.html)) maps every command, agent and skill that ships. The six-phase workflow is shown end to end in [`examples/url-shortener/`](./examples/url-shortener/), and the state file it keeps is described in [`plugin/references/state-schema.md`](plugin/references/state-schema.md).

## Privacy & telemetry

Signal has **no analytics, no telemetry, no usage pings, and no remote logging**. All state lives in `.planning/` in your repo, and checkpoints in its git folder. It is a tool for driving AI models, so your code and docs go to the models its features use; that is what it is for. Beyond Claude Code's own calls to Anthropic's API, the network calls it makes are:

1. **Version check:** `/sig:status` queries the public GitHub API for Signal's latest release tag, so it can tell you when an update is available. The result is cached about 24 hours and fails silently when offline. Nothing but the request itself is sent.
2. **Origin-drift check:** `/sig:resume` and `/sig:status` run a bounded, read-only `git fetch` against **your own** git remote, to warn when work was pushed that your `STATE.md` doesn't reflect yet, and (`/sig:resume`) to see whether a checkpoint's work was merged. No data goes to Signal or any third party; it is non-interactive and is skipped when offline, on an auth prompt or on a timeout.
3. **Crossing off built items:** `/sig:build` and a sprint run a bounded, read-only `git fetch` of **your own** remote's main branch, to cross off backlog items and bugs whose work has been merged there. No data goes to Signal or any third party; it is non-interactive, and on a failure it uses the copy last fetched.
4. **Jev (optional, off unless you set a key)** — with `TYPESAFE_API_KEY` set — in your environment or in the project's `.env` (used only when git confirms the file is ignored: a cloned repository's committed key is its author's, not yours. A copy with no git at all — a ZIP download — is not protected by this check) — `/sig:resume` and `/sig:ship` ask TypeSafe's Jev model whether paragraphs of your `STATE.md` contradict the project's current facts (phase, current Epic, in-flight work, version), and `/sig:ship` also asks, for each open bug a released changelog section mentions, whether that section says it was fixed. It sends each paragraph with those facts, and each such changelog section, to `api.typesafe.ai`. Get a key from [TypeSafe](https://typesafe.ai); no key, no call. What it is and is not: **advice only** — it never blocks a ship; it reads **`STATE.md`, and `BUGS.md` against `CHANGELOG.md`, only**; it judges only against the facts Signal derives (it cannot know what you did not record, and dates and counts are compared by code, not by the model); and it is a model's judgment, so **results can vary between runs**. `/sig:docs-sweep` never calls it.

A feature that adds a call adds a line here. `node tools/audit-network-calls.js` scans Signal's source under `plugin/` and `tools/` for network code and prints each call it finds; exit 0 means every call it **recognised** is listed here. It is a text search, not a proof.

## Open Source Origins

Signal began as a synthesis of other people's work, and parts of it are still built from them. Listed with thanks to their maintainers. [`docs/vs.md`](./docs/vs.md) says when to use Signal and when to use one of these, or plain Claude Code, instead.

- **[GSD (Get Shit Done)](https://github.com/gsd-build/get-shit-done):** execution orchestration and file-based `.planning/` state. Ported in v1.
- **[Agent Skills](https://github.com/addyosmani/agent-skills) (Addy Osmani):** on-demand skills, specialist agents, anti-rationalization tables. Ported in v1.
- **[superpowers](https://github.com/obra/superpowers) (obra), [planning-with-files](https://github.com/OthmanAdi/planning-with-files) (OthmanAdi), [compound-engineering](https://github.com/everyinc/compound-engineering) (Every Inc), [gstack](https://github.com/garrytan/gstack) (Garry Tan), [pm-skills](https://github.com/phuryn/pm-skills) (phuryn), [oh-my-claudecode](https://github.com/Yeachan-Heo/oh-my-claudecode) (Yeachan-Heo), [GSD Skill Creator](https://github.com/Tibsfox/gsd-skill-creator) (Tibsfox):** patterns studied or borrowed.

See [`LICENSES.md`](LICENSES.md) for the MIT license texts of the ported projects.

## License

MIT. See [`LICENSE`](LICENSE).

## Security

Found a vulnerability? See [`SECURITY.md`](./SECURITY.md). The preferred channel is a private GitHub advisory; email backup available.
