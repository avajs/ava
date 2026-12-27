# Default reporter and interactive mode worklog

Working notes, not an official design document. The interactive decisions below were discussed after the current implementation was written and have **not yet been implemented**. Resume by reviewing the existing changes and implementing the agreed behavior, rather than treating the current UI or documentation as authoritative.

## Context and scope

- Worktree: `/Users/markwubben/GitHub/copilot-worktrees/ava/novemberborn-symmetrical-garbanzo`, branch `novemberborn-rendering`. The changes are uncommitted. Preserve the existing work and unrelated changes.
- This redesign is for AVA's default human-readable reporter. Preserve TAP behavior. Exclude #2565, #1330, live assertion counts, and multiple assertion failures. Consider the timing issue #1668.
- Keep minimal and `--verbose` regular reporting. Group results and persistent failures by file. The reporter can be redesigned freely; there is no requirement to retain the old implementation.
- Preserve test output, error and interrupt handling, exit behavior, terminal restoration, and redirected streams. No PR was requested.
- The user wants to see **both** proposed AVA title-bar designs when implementation is ready: a full-width tinted background and a smaller colored accent/divider.

## Current implementation

- **Layout and reporter:** Reporter files were moved from `lib/reporters/` to `lib/reporter/`; the default reporter is `lib/reporter/reporter.js`, with `tap.js` staying there for now. Imports, including the TAP plugin entry point, were updated. The old line-writer abstraction was removed. The minimal view prints failures, known failures, and logs; verbose output groups test results by file when workers finish. Failure details remain grouped by file. The reporter still uses the inherited two-space outer indentation.
- **Regular progress:** On a capable TTY, `reporter.js` maintains an up-to-100-entry completion queue and an 80 ms spinner/progress timer. It sanitizes titles before rendering and removes the progress line on completion or interruption. Non-TTY output does not use this progress line. This is not yet the agreed interactive pacing and failure-priority behavior.
- **Shared model:** `lib/reporter/result-model.js` tracks files, selected and pending tests, completions, skipped/todo tests, hooks, and diagnostics. It retains and marks old entries stale across reruns, replaces selected entries by title, tracks file completion, and preserves pending test logs on timeout or interrupt. `forgetFile()` removes a deleted test file. Its existing partial-run and identity behavior needs review against the decisions below.
- **Result navigation:** `lib/reporter/interactive.js` provides an alternate-screen tree during runs and watch reruns, file/test expansion, colored statuses, selection, sift-inspired movement and failure jumps, fuzzy name search, help, a spinner, and an `o` output view. It captures reporter output, restores terminal/input state on close, and sanitizes controls while preserving safe styling when colors are enabled. `lib/reporter/result-navigation.js` also provides line-oriented listing, search, details, and failure navigation for the non-interactive watch path.
- **Output spool:** `lib/reporter/output-spool.js` writes framed stream chunks to a private temporary file and replays them in order when interaction closes. Redirected stderr stays live. The current interactive transcript is a bounded chronological tail of 2,000 lines / 256 Ki characters, not the agreed retained-result-based `o` view.
- **CLI and watch integration:** `lib/cli.js` adds `-i` / `--interactive`, opens the view before an explicitly interactive run, handles queued actions, and can transition to watch with `w`. `lib/watcher.js` connects the view to watch runs, file/title filters, reruns, snapshot updates, and retained results; it removes deleted test files from the model. The current `q` aborts active runs, normal runs cannot yet enter interaction with `i`, and filter and queue behavior differs from the decisions below.
- **Timing:** `reporter.js` currently shows durations above the threshold only for serial runs, acknowledging that concurrent tests affect one another's timings. The redesign should continue to consider #1668 rather than implying concurrent timing is isolated.
- **Tests and docs:** Non-TAP reporter tests use fakes and snapshots under `test/reporter/`, including rendering, errors, model retention, navigation, progress, terminal control sanitization, and stream restoration. Integration fixtures and tests cover terminal interaction; `test/watch-mode/result-navigation.js` covers retained watch results. The command-line, configuration, and watch documentation were updated to describe the current implementation, not the later decisions. Some fixtures remain under `test-tap/`; the user said that can be cleared up later.
- Earlier in this session, 80 reporter/watch tests, TAP reporter regression tests, and `tsc --noEmit` passed; XO reported warnings but no errors. Pseudo-terminal checks covered interaction, watch transition, terminal restoration, color, and `--no-color`. These are historical results, not validation of the decisions below.
- A playground is at `~/Desktop/ava-reporter-playground`, linked to this worktree through `node_modules/ava`. Run `npm run interactive` there. It includes intentionally failing, passing, logged, slow, skipped, todo, and snapshot tests.

### CI verbosity

The user wants the **default human-readable reporter always to print verbose output in CI**. This is a pending decision, not yet implemented: `lib/cli.js` currently passes `verbose: combined.verbose === true`, without automatically enabling it when `isCi` is true. Apply this to the default reporter, not TAP or other reporter plugins, and retain append-only output when streams are redirected. Verify CI detection, explicit verbosity settings, and ordinary non-CI behavior.

## Agreed interaction

- An ordinary terminal run starts with the regular reporter. During the run, `i` enters interaction; once entered, it remains open after the run. Show `i interactive` in the in-progress status only when interaction is available, not as permanent scrollback.
- Terminal watch mode starts in the interactive view. `--interactive` explicitly starts interaction. Interaction requires terminal input and output; do not take over piped or redirected input. An explicit `--interactive` without suitable terminals fails clearly. TAP and reporter plugins are outside this interaction.
- In a non-watch run, `q` while tests are running returns to inline output and lets the run finish; `i` can re-enter while it is still active. After the run, `q` exits.
- In watch mode, `q` quits watching, returns to regular output, and lets any active run finish. `i` can re-enter while that run is still active. Drop queued reruns when quitting watch; do not schedule future watch reruns.
- Ctrl+C interrupts immediately, restores the terminal, and exits with interrupted status. After restoring the terminal, print a copyable AVA invocation containing the last selected filters and other options needed to reproduce the run. Print this invocation only on Ctrl+C, not on `q`.
- Leaving interaction restores the regular reporter output to scrollback at its normal verbosity. Re-entering and leaving repeatedly must not replay any captured segment more than once.
- A non-watch interactive run retains its most recent run's exit status after clearing results. Quitting watch does not fail merely because tests failed; preserve actual runtime-error and interrupt handling.

## Presentation and progress

- The tree and regular output should share file headings, status symbols, colors, and test-detail formatting. Interaction adds selection and expansion controls; regular output stays append-only. Test logs and errors should be visually grouped with their test, using vertical lines extending from test titles. Do not retain the inherited universal two-space outer indent without a reason.
- Put progress at the bottom: a stable, single-line summary followed by a command row. Use `·` separators. Adapt the command row to width by showing whole, prioritized hints without wrapping; retain `?` and the context-sensitive `q` hint longest. Recompute on resize.
- The summary counts **all retained results**, with stale counts within each status, for example `10 passed (2 stale) · 2 failed (1 stale)`. On narrow terminals shorten labels, then use compact symbols as a last resort, such as `104✓(2~) · 3✗(1~) · 1−`. Provide a symbol legend in help, not a duplicate full summary.
- Use the existing status colors: green passed, red failed, yellow skipped, blue todo. Dim stale results and mark them independently of color. Respect `--no-color` and provide a monochrome fallback.
- Use an AVA title bar without the word “interactive”. The logo palette is muted purple `#4B4B77` and blush `#E0C7C1`; account for terminal contrast and monochrome. Try a breathing `● watch` indicator first. A spinner communicates an active slow run; it settles to `✦` when ready, even after failures. Do not assume a new animation setting is required.
- Make completion pacing subtle: start by trying 10 frames per second, revealing one completed test per frame where possible and batching when the buffer grows. Failures bypass the buffer and appear on the next frame. Flush the backlog immediately when the run finishes; never delay test execution or final output. The summary reflects actual results immediately, even while the tree is catching up.
- Initially follow newly revealed results. Manual selection movement stops following; provide an explicit way to resume. Keep file and test positions stable after they appear, update rerun results in place, and keep selection attached to the same result. If it disappears, select the nearest remaining row.
- Resize while preserving the selected result where possible; shrink the results area before sacrificing the summary or command row.

## Output, navigation, and search

- Keep both the interactive tree and a separate `o` output view. The output view is always verbose and built from retained results, grouped by file, rather than a bounded chronological tail. `o` jumps to the selected test or file's output; switching back preserves the selection. Exact event arrival order is not required.
- Attribute logs and errors to their test when possible. Put arbitrary stdout/stderr that cannot reliably be attributed in a clearly labeled section rather than guessing; preserve it in regular terminal output too. In watch mode retain unattributed output for the latest run only.
- Preserve test-produced colors and text styling in the interactive view, while stripping cursor-moving and screen-control sequences that would disrupt the UI. Regular terminal output remains unchanged.
- Show hook failures, worker crashes, and other file-level errors under their file, without inventing a test. They remain visible and searchable.
- Search file and test names, logs, and errors without filtering the tree. Jump to the owning test, expand details, and highlight a match. Stale results are searchable.
- Search defaults to results matching the active run filters; with no filters this means all retained results. Provide a visible scope toggle to search all retained results, including stale ones.
- During query entry, arrow keys move between matches while `j` and `k` remain text. After Enter, arrows and `j` / `k` move between matches; Escape returns to ordinary tree navigation. Retain the broader sift-style navigation discussed earlier, while avoiding conflicts with other Node ecosystem tools.

## Filters, reruns, and retained results

- Use **one editable filter set**, initialized from CLI file globs/paths and `--match` patterns. Edit it interactively using the same CLI syntax, including multiple patterns. Project configuration and unrelated CLI options still apply. Search navigates retained results; filters determine what runs.
- Show active filters. Confirming a changed filter starts a run. Changes made during a run coalesce into one follow-up run using the latest filters.
- `r` reruns the current filter set. In watch mode, ignore `r` during an active run and briefly indicate that a run is already in progress. This does not suppress file-change-triggered reruns.
- `a` runs everything, temporarily ignoring the editable filter set, then restores it. During a run, queue `a` for immediately afterward rather than trying to upgrade the current run. If a filter also changes before the current run ends, perform the all-tests run once and leave the latest filter active, without an extra immediate filtered run.
- Provide a separate rerun-selection command: rerun the selected test when it can be identified precisely, or the whole file when the file is selected. If exact selection is not possible, explain rather than silently broaden it. Temporarily override the editable filters for a selected result outside them, and restore the filters afterward.
- `f` reruns failing files. `u` updates snapshots after a confirmation that shows scope. Both are available only after the current run completes, rather than being queued during it.
- `w` during an ordinary run starts observing changes immediately; defer any follow-up run until the current run finishes.
- Mark prior results stale when a new run begins and replace each as fresh results arrive. For example, starting with two filtered tests, running all 10 with `a`, then pressing `r` leaves two current results and eight stale, even if they share a file.
- Keep results outside the active filter visible and counted as stale. When a file is deleted, remove its results. Remove unmatched old tests after a file rerun only when AVA knows the file was fully rediscovered; keep unseen tests stale for filtered or interrupted reruns.
- `c` clears **all** retained results, their logs and errors, and the latest unattributed output. It does not change filters or start a run. It is available only after a run completes and requires no confirmation.

## Resume considerations

- Reconcile the shared model, terminal spool, and watcher lifecycle with these decisions. In particular, handle per-test staleness during partial reruns, temporary filter overrides, terminal restoration, and quitting watch without aborting the active run.
- Preserve output that cannot be attributed to individual tests without pretending otherwise. Verify full output replay and redirected stderr separately.
- Update the relevant documentation and fake-driven snapshots/tests. Add focused simulated-TTY coverage for entry/re-entry, `q`, Ctrl+C, filters and overrides, pacing, clearing, watch reruns, and output restoration. Validate TAP independently.
- Review title-bar alternatives with the user when implemented. Other shortcut assignments and exact narrow-terminal behavior can be worked out while implementing; do not present guesses as already agreed.

## Ideas from other runners

The user explicitly excluded these research leads from the first release. Keep them as future references, not requirements or implementation tasks.

- **Inspect a running or stuck test:** [nextest](https://nexte.st/docs/reporting/#live-output) can show running tests, elapsed time, and captured output on request, including via signals. This goes beyond a spinner; AVA would need to distinguish reliable per-test information from output it cannot attribute.
- **Slow-test investigation:** [pytest's duration report](https://docs.pytest.org/en/stable/how-to/usage.html#profiling-test-execution-duration) lists the slowest tests; [nextest](https://nexte.st/docs/features/slow-tests/) also surfaces a slow test while it is still running. Any AVA design must account for concurrent timing limitations and #1668.
- **Expandable diagnostic detail:** [pytest](https://docs.pytest.org/en/stable/how-to/output.html) offers shorter and longer tracebacks and adjustable diff detail; [Jest](https://jestjs.io/docs/cli#--expand) has `--expand`. An interactive detail toggle could avoid forcing a choice between concise output and the full diagnostic.
- **Source locations:** [Vitest's verbose reporter](https://vitest.dev/guide/reporters#verbose-reporter) can include test file and line locations. A selectable/copyable location or terminal hyperlink could make navigation to a result easier, subject to reliable locations and terminal support.
- **Review after the process exits:** [Vitest's HTML reporter](https://vitest.dev/guide/reporters#html-reporter) produces a reviewable report, including a portable single-file option. This is distinct from the agreed live terminal view and may be better suited to a separate reporter/plugin rather than the default.
- **Prior failures:** [pytest](https://docs.pytest.org/en/stable/how-to/cache.html) supports rerunning last failures across invocations and a failed-first mode. AVA already caches and schedules previously failing **files** first outside CI (`lib/scheduler.js`); the additional idea would be a deliberate cross-invocation rerun action or finer-grained selection, not failed-first scheduling from scratch.

## Additional user direction: debugging, monitoring, and IDEs

These ideas were raised after the decision walkthrough. They are not implemented, and their first-release scope has not been settled. Do not confuse the debugger request below with the excluded running-test inspection research above.

### Debugger attachment

The user wants to press `d` while interactive, see an attachment prompt with the port or discovered endpoint, and wait for a debugger to attach before tests can be rerun.

Existing constraints:

- `lib/cli.js` already supports an inspector-based debug command, detects whether the main process is inspected, and currently rejects ordinary watch mode while debugging.
- `lib/worker/base.js` opens an inspector in the test worker and waits for attachment before loading the test file. This is a starting point, not support for attaching from the interactive view.
- Tests execute in workers, so attaching only to the CLI process would not satisfy test debugging. Discover and expose the actual worker endpoint, account for worker replacement across reruns, and avoid multiple workers contending for a fixed port.
- The terminal UI must remain responsive while waiting for attachment, with cancellation and terminal restoration intact. Waiting should not be mistaken for a hung test or trigger the ordinary timeout.

Agreed direction:

- Debugging is **file-specific**: enter debug mode for a selected file and run that file, temporarily overriding the editable filters without losing them.
- Pause automatic watch reruns while debugging is active. Replace the title bar's watching status with a debugging status for this period.
- Leave debug mode when the debugger disconnects, or through an explicit AVA-side disconnect input. Restore the ordinary watch status afterward if watching was enabled.
- Continue tracking file changes while watch reruns are paused, and coalesce them into one catch-up run after debugging ends.

Still to settle: behavior during an already active run, the disconnect key and how to close an attached debugger safely from AVA, and how to detect disconnect reliably with the current worker inspector lifecycle. The endpoint belongs to the debug worker and must be rediscovered if that worker is replaced.

#### Existing debugger behavior checked

- `ava debug test.js` selects one test file and opens the worker inspector at `127.0.0.1:9229` by default. `--host` and `--port` override this; `--port=0` allocates an available port. Node advertises the actual WebSocket endpoint through worker stderr, which AVA forwards.
- The worker calls `inspector.open(port, host, true)`: it waits for the debugger's startup-resume handshake before loading the test file. `--break` adds a `debugger` statement immediately before that load. Required modules have already been loaded at this point.
- Debugging disables AVA's global timeout and exposes `test.meta.debugMode`. It does **not** automatically make tests serial; use `--serial` if needed.
- Without an already active main-process inspector, selecting anything other than one file bails before tests run. If the CLI process is already inspected, AVA sets debug mode and assumes its workers are also inspected by the external debugger; this path allows multiple files. The VS Code recipe describes the JavaScript Debug Terminal and a launch configuration for this.
- Integrated debug mode is rejected in CI and ordinary watch mode; TAP is unavailable in debug mode. Existing debug integration tests mostly cover these restrictions, with a separate test for `test.meta.debugMode` under an inspected CLI.
- A live probe on Node 26.15.0 ran `ava debug` against the existing slow reporter fixture with `--port=0 --timeout=50ms --verbose`. The worker advertised an allocated endpoint, produced no test output before attachment, accepted `Runtime.runIfWaitingForDebugger`, completed successfully despite taking longer than 50 ms, and preserved worker output. This checks the default worker path, not IDE auto-attachment or repeated debug reruns.

This means the interactive attachment workflow should reuse the existing worker startup handshake rather than merely open a CLI inspector. Keeping the UI alive and arranging attachment across reruns remain new work.

### Monitoring panel

The user wants an interactive monitoring panel for AVA's internal watch diagnostics, particularly understanding which file changes trigger a run. `lib/watcher.js` currently emits `ava:watcher` debug messages covering detected and ignored changes, temporary files, compilation, dependency tracing, and rerun selection.

Capture diagnostics as a separate monitoring source rather than mixing them with test logs or attributing them to tests. Keep the existing debug logging useful outside the UI, and avoid taking over the global debug logger. Storage limits and how to open the panel still need decisions.

The panel could later expose plugin status, for example testcontainers container lifecycle and health. This is a future extension, not a request to implement a testcontainers plugin now.

### IDE integration

The user sees the shared results and interactive controls as a foundation for IDE plugins and agreed to intent-based commands. This is explicitly **not a blocker**: make small architectural allowances where practical, without requiring an IDE integration for this release. Keep the presentation independent of control and result data; investigate a small command abstraction reusable by terminal keys and IDE clients.

Prefer structured run/result/status events over parsing the human-readable output or ANSI redraw stream. The current internal experimental protocol in `types/plugin-protocol.d.ts` already supplies structured run messages to reporters, but supports only the reporter capability: it is not yet an external IDE control protocol. `worklog/plugin-protocol.md` discusses future controller and service capabilities.

Commands should describe intent and scope (rerun filters, run all, rerun selection, update snapshots, enter/leave watch, attach debugger), not keyboard letters. A shared dispatcher can enforce availability, queued actions, and temporary filter overrides without duplicating lifecycle logic. Intent-based commands are agreed; no public API or transport is approved. Monitoring data should likewise be reusable outside the terminal panel.
