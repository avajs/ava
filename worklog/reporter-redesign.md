# Default reporter and interactive mode worklog

Working notes, not an official design document. The decisions below are now implemented unless listed as a limitation or unresolved validation issue. No PR was requested.

## Context and scope

- Worktree: `/Users/markwubben/GitHub/copilot-worktrees/ava/novemberborn-symmetrical-garbanzo`, branch `novemberborn-rendering`. Preserve existing work and unrelated changes.
- This redesign is for AVA's default human-readable reporter. Preserve TAP behavior. Exclude #2565, #1330, live assertion counts, and multiple assertion failures. Consider the timing issue #1668.
- Keep minimal and `--verbose` regular reporting. Group results and persistent failures by file. The reporter can be redesigned freely; there is no requirement to retain the old implementation.
- Preserve test output, error and interrupt handling, exit behavior, terminal restoration, and redirected streams. No PR was requested.
- The user wants to see **both** proposed AVA title-bar designs when implementation is ready: a full-width tinted background and a smaller colored accent/divider.

## Current implementation

- **Layout and reporter:** Reporter files moved from `lib/reporters/` to `lib/reporter/`; the default reporter is `reporter.js`, with `tap.js` staying there. Imports, including the TAP plugin entry point, are updated. The old line-writer abstraction and universal outer indentation are removed. Minimal output prints failures, known failures, and logs; verbose output groups results by file when workers finish. Failures remain grouped by file. CI and redirected output use searchable text status labels and separate summary lines; only CI forces verbose output.
- **Progress and presentation:** Both views use 100 ms presentation frames. Interactive completions are buffered, failures bypass the buffer, and completion flushes immediately; summary counts use actual retained results. Inline progress keeps the last displayed completion alongside the spinner until another replaces it, with a separate color-keyed `i interactive` hint below when interaction is available. Both progress lines are cleared before regular output, notices, interaction, or completion. The bottom summary and width-fitting hints use status colors/symbols and stale counts. Manual movement stops following; Escape resumes. `B` switches between the accent and tinted AVA title bars; the right-aligned watch dot pulses while watching, even when idle.
- **Shared model:** `result-model.js` retains stale results across partial reruns, updates entries in place, records declared names, and removes deleted tests only after successful rediscovery. It preserves pending logs on timeout/interruption and latest-run unattributed stdout/stderr. `clear()` removes retained results/output without changing filters.
- **Navigation and output:** `interactive.js` has the sift-style tree movement, expansion, details, non-filtering name/log/error search with active-filter/all-result scope, and a verbose retained-result-based `o` view that jumps to selection. Non-expandable entries have a square marker; successful logged hooks and file diagnostics retain their proper meaning, and the output view identifies stale and partially stale results. Search opens matching files, collapses and dims nonmatches, and restores the previous tree state on exit. In active search, braces navigate matches, brackets navigate matching failed tests, and Ctrl+U clears the query. `0`/`1`/`2` collapse files, open files, or open all available test details. `result-navigation.js` retains the line-oriented non-TTY watch commands. The legacy duplicate interactive watcher dispatcher is removed; terminal CLI interaction uses the shared controller.
- **Output spool:** `output-spool.js` stores stream chunks in a private temporary file and replays each captured segment once when interaction closes. Redirected stderr stays live. The old bounded transcript is still captured for compatibility with spool tests but no longer powers `o`.
- **CLI and lifecycle:** `run-controller.js` owns intent dispatch, editable CLI-style filters, temporary overrides, run-all priority/coalescing, and raw-input entry/re-entry. Ordinary runs start inline; `i` enters and `q` returns without aborting. Watch `q` drops queued reruns and lets the active run finish. Ctrl+C restores output, interrupts, and prints one invocation with edited filters and supplied CLI options. `w` toggles automatic observation without leaving the browser or aborting the active run. `R`, `f`, `u` (with scope confirmation), and `c` are post-run commands.
- **Debugging and monitoring:** `d` runs the selected file behind a loopback inspector gateway and waits for attachment, or disconnects when already debugging. The panel gives VS Code PID and Chrome instructions; Chrome discovery endpoints advertise only gateway URLs. Remote disconnect also releases the run. Continuing without attaching exits debug mode when the tests finish. Watch changes accumulate during debugging and produce one catch-up run afterward. `s` shows bounded internal watcher diagnostics. Commands are internal intents, not a public IDE protocol.
- **Live notices:** `lib/notices.js` validates and retains notices by trusted source/ID, deduplicates identical publications, replaces changed notices in place, and expires run/file scopes at the next run. It tracks reviewed content across reruns and marks new or changed content unread. Core startup/configuration warnings use the same path. Plugins receive `publishNotice()` independently of reporter capability; the host supplies their namespace and treats invalid messages as fatal protocol failures. Notices do not change test counts or exit status by severity alone.
- **Notice presentation:** The browser indicates unread notices under the title; `n` opens a view of fully expanded notices and marks them reviewed, with Escape to return. Reviewed notices can be reopened, while unchanged notices on reruns do not prompt again. Severity uses symbols, AVA's source label is omitted, and plugin sources and file context remain visible. Safe ANSI SGR styling is preserved when color is enabled, including the cyan configuration path; other terminal controls are stripped. It preserves test selection on arrival and includes notices in `o`. `c` clears results, not notices. Regular output prints notices under a heading, safely around progress; when a plugin owns stdout, notices go to stderr, preserving TAP and other machine-readable output. Time-limited notice dismissal is a future idea, not implemented.
- **Timing:** `reporter.js` currently shows durations above the threshold only for serial runs, acknowledging that concurrent tests affect one another's timings. The redesign should continue to consider #1668 rather than implying concurrent timing is isolated.
- **Tests and docs:** Non-TAP tests use fakes and snapshots under `test/reporter/`, covering rendering, model identity/retention/deletion, search, output, pacing, clearing, filter overrides and queue priority. Simulated-TTY integration covers inline entry/re-entry, graceful watch quit, SIGINT restoration/invocation, forced-CI verbosity, and both AVA/remote debugger disconnect with watch catch-up. `test/watch-mode/result-navigation.js` covers retained line-mode results. Command-line and watch docs now describe the agreed commands. Some fixtures remain under `test-tap/`, as previously deferred.
- Earlier in this session, 80 reporter/watch tests, TAP reporter regression tests, and `tsc --noEmit` passed; XO reported warnings but no errors. Pseudo-terminal checks covered interaction, watch transition, terminal restoration, color, and `--no-color`. These are historical results, not validation of the decisions below.
- A playground is at `~/Desktop/ava-reporter-playground`, linked to this worktree through `node_modules/ava`. Run `npm run interactive` there. It includes intentionally failing, passing, logged, slow, skipped, todo, and snapshot tests, a configuration notice, and examples of stdout and stderr.

### CI verbosity

The default human-readable reporter now always prints verbose output in CI: `lib/cli.js` passes `verbose: isCi || combined.verbose === true`. Integration coverage confirms this overrides `--no-verbose` in CI without changing non-CI verbosity or TAP/plugin selection. Redirected output remains append-only.

### Previous milestone validation and current limitations

- Combined reporter/debug/watch validation: all 116 passed (70 reporter, 18 debugger, 28 watch), including SIGINT, both debugger disconnect paths, `w` observation/catch-up, and input restoration even when output replay fails.
- TAP reporter regression: 7 passed. Full XO, `tsc --noEmit`, and diff checks passed; complexity/depth warnings remain.
- Inspector validation initially reproduced a native Node crash during shutdown. At this milestone the backend waited for the release WebSocket close handshake before closing the inspector, terminated the debug worker on release failures, and isolated interactive inspectors in child processes. Later changes restored support for the configured worker mode. Repeated debug and combined reporter/debug runs passed, followed by the 116-test combined run.
- The title variants are available through `B` but still need the user's visual comparison in a real terminal. Interactive search scopes use file patterns and title matching. The user explicitly agreed to defer exact line-number search scoping: declaration ranges are only computed when execution enables line selection, and an all-tests run has no such metadata. Unconditional parsing is not part of this release.
- No public IDE protocol or plugin/container monitoring API is defined. The shared model, internal intent controller, and monitor panel are foundations only.

### Latest follow-up: watch toggles and notices

- Pausing watch retains the screen, active execution, and explicit manual actions; `q` still drops queued work. Reactivation observes changes and waits for the actual active API promise, including a watch-owned run. Generation checks prevent an obsolete asynchronous watcher from taking ownership after another toggle.
- Watch shutdown removes API/state observers and debounce timers without closing the shared controller. Shared terminal input stays referenced while paused; the legacy line-reader path retains its existing unref behavior. This fixes natural process exit when paused and waiting for input.
- Watch activation observes the current run plan as well as future runs, preserving snapshot/touched-file tracking and failure accounting during transitions. Monitoring reports when filesystem observation has started.
- A single contextual `d` replaces `d`/`D`; `s` replaces `v`. Command-line and watch documentation reflect these controls and notice behavior.
- Removed the unrequested Vim-style `g`/`G`, `j`/`k`, and `za`/`zo`/`zc`/`zR`/`zM` shortcuts. Arrow keys navigate both the tree and search matches; Home/End select first/last; Enter/Space toggle details and arrows open/close. There is no pending `z` prefix to consume ordinary rerun/output commands.
- Follow-up feedback: removed `h`/`l`, and test/failure jumps now expand the target and close the previous result. Tests without details have no expansion arrow. Escape resumes following and closes automatic details without closing a manually opened result; it also closes help, monitoring, and output first when those views are active.
- Help is grouped, color-coded, scrollable and modal. The command bar highlights keys, prioritizes watch before output, and labels watch-mode `q` as quit. Results and footer have divider bars, the title is unindented, and watch status is right-aligned with only the dot pulsing. Monitoring highlights file paths.
- Inline and interactive output use the same result and summary formatter. File, log, error, source, stack and summary sections are labeled; per-test blank separators and unnecessary log indentation are removed. A source excerpt replaces the duplicate location when it supplies the same information. Status counts include known failures and stale counts.
- Expanded the Desktop playground with 72 serial slow scenarios, including intentional failures and logs, to make following and navigation easier to experience.
- Validation of this feedback: 228 combined reporter/plugin/watch/debug tests passed, followed by a new source-excerpt fallback regression; the TAP reporter, CLI integration suite, selected snapshot integration, full XO, TypeScript, and diff checks also passed. XO still reports complexity/depth and existing comment warnings. Regular-run entry with `i` was reproduced successfully in a real pseudo-terminal, including through the Desktop playground's npm script; the user subsequently confirmed it works.
- Added fake-driven notice identity/scope/safety/focus tests and real-process coverage for repeated pause/resume during manual and watch-owned runs. Plugin tests cover startup/live delivery, trusted namespaces, replacement/deduplication, notice-only activation/flush, stdout protection, and fatal invalid-message handling.
- Follow-up validation: all 218 combined reporter/plugin/watch/debug tests passed, plus 7 independent TAP reporter regressions. Full XO, TypeScript, and diff checks passed; lint warnings remain. The combined run exposed a test that edited a file before the watcher had actually started under load; it now waits for the monitoring readiness message rather than a fixed delay. Notice safety coverage also checks carriage returns, backspace, and bell controls.

### Latest presentation and debugger refinements

- Known failures now use the same `⚑` marker as the compact summary, replacing `[expected fail]`. The marker remains meaningful without terminal styling; unexpected passes retain their explicit label.
- Inline progress has a blank line above it and uses the ordinary result formatter and colors after sanitizing untrusted file and test names. It keeps the cursor on the progress row between frames instead of moving vertically on each spinner tick; terminal movement is still required when showing or clearing the two-line display.
- During ordinary terminal runs, the progress hint introduces interaction with “Press i for interactive mode.”
- Interactive rendering updates changed lines rather than clearing the whole screen on every frame, and falls back to a full redraw on resize. The pulse therefore updates only the title line while idle. File rows no longer show `[finished]` or `[incomplete]`; active files use a subtle pending marker and stale/partial results retain explicit markers.
- Search highlights matched text rather than indentation or entire rows, preserving safe styling and grapheme clusters. Output and monitoring have contextual command hints; output does not offer search or expansion. The title uses a compact text header.
- Commands unavailable during a run identify the specific action that must wait rather than showing a generic message.
- Unavailable-action messages use a bold yellow warning and a `!` marker, so they also stand out without color.
- `w` is labeled “stop watching” because it closes observation, not merely pauses automatic reruns. Manual runs and the active run remain available. On a Mac keyboard, Fn + Up/Down generates Page Up/Down; Ghostty's default Command + Page Up/Down instead scrolls terminal history.
- VS Code's JavaScript debugger sends a bare `Host: localhost` on its WebSocket request, which the gateway formerly rejected. It now accepts bare loopback hosts as well as loopback hosts with the gateway port, while continuing to reject untrusted hosts. The installed VS Code debugger watchdog successfully attached through the gateway to a real Node inspector. The VS Code recipe documents both host/port and `websocketAddress` attachment.
- When a debug endpoint is ready, AVA requests an OSC 52 clipboard copy of the PID and notes that terminal support is required. Escape leaves the endpoint view without disconnecting, and `e` reopens it while waiting.
- VS Code's Attach to Node Process command uses a PID and cannot accept the URL. AVA reserves the gateway before starting the debug worker and advertises its port in the worker's `--inspect-port` argument, which the installed VS Code debugger reads when attaching to a process. The user confirmed that PID attachment and connection detection work.
- Chrome's discovery parser requires a Content-Length rather than chunked JSON responses. An isolated Chrome profile discovered the gateway after that fix, and its bundled DevTools frontend attached. The gateway prefers Chrome's default port 9229, then stable fallback 9230; if both are occupied, it reports an error without disturbing either owner. Chrome's Configure dialog only needs the fallback address added once.
- Chrome identifies each target as `AVA`, followed by the selected test title when applicable. The target URL identifies the file. The debugger view groups and colors its VS Code and Chrome guidance, highlights the PID and target, and keeps instructions readable without color.
- macOS does not register `chrome:` links with Launch Services, so the debugger view uses `o` to open the address explicitly in Google Chrome rather than emitting a misleading terminal hyperlink. Other platforms retain the address for manual use.
- Chrome discovery advertises the selected test's encoded absolute file URL in place of `file:///`, so its target list identifies the file path.
- The debugger view identifies JetBrains' Attach to Node.js/Chrome configuration and displays the actual loopback host and port for JetBrains and other inspector clients. The WebStorm recipe also explains discovery for clients that require a WebSocket URL.
- Selecting an individual test for debugging reruns just that test and installs a temporary inspector breakpoint at its callback's source location after setup hooks, without the initial AVA breakpoint. When no location is available, AVA uses a function breakpoint. The debugger may not list AVA's temporary breakpoint because it belongs to a separate inspector session. Ordinary, async, macro, and bound callbacks are supported; proxy callbacks report a warning and run without the breakpoint. Selecting a file retains the initial breakpoint. Chrome discovery includes the selected test title.
- Interactive debugging now respects worker-thread configuration instead of forcing a child process, preserving shared-worker connections. For threads, a short-lived helper advertises the gateway port to VS Code's PID picker; its PID is distinct from the test process and it exits when debugging ends. Node itself writes inspector lifecycle messages to the parent process's stderr for thread inspectors.
- The installed VS Code debugger watchdog attached through the thread helper's advertised port and resumed a paused test; the VS Code picker UI itself was not exercised.
- Thread inspectors suppress Node's native listening and ending banners. Node still prints attachment messages directly to stderr; AVA waits for that output and fully repaints on debugger transitions, including the internal release connection.
- On interrupt, the resume invocation reads the project's current `devEngines.packageManager` and uses npm, pnpm, Yarn, or Bun as configured. Missing configuration keeps the `npx` default; unreadable, invalid, unsupported, or ambiguous declarations produce a warning before falling back.
- Follow-up validation: 260 reporter, debugger, watch and plugin tests passed, as did 7 TAP reporter regressions, focused XO, TypeScript and diff checks. An isolated Chrome profile showed the named target and its bundled DevTools frontend attached; the standard inspect action's remotely hosted frontend was not verified in the headless check.
- The debugger view gives VS Code and Chrome instructions, scrolls on short terminals, and offers `c` to continue when attachment cannot be detected. Continuation does not claim that a debugger attached and the user may still need to resume a paused debugger.
- Regular and interactive output separate file/summary sections and detailed tests with blank lines, and label known AVA assertions such as `Assertion failed: t.is()`.
- The debugger endpoint view omits and ignores the watch shortcut; watch controls remain available after leaving that view.
- The endpoint view names Chrome DevTools as an option rather than implying browsers cannot provide a debugger.
- The output view prioritizes scrolling and returning to results, rather than advertising result-specific actions. Result-navigation shortcuts no longer move the hidden selection while output is visible.
- File and title filter editors show their current patterns, explain that an empty input clears the filter, and support Ctrl+U to empty the input before applying.
- Untouched filter values and the empty-input placeholder are dimmed; edited text uses normal styling.
- Validation: 236 reporter, debugger, watch and plugin tests passed; the TAP reporter regression passed. Focused lint, TypeScript, and diff checks passed with existing complexity warnings. A real pseudo-terminal check confirmed entering interaction, returning inline, retaining worker output, and restoring the terminal. Remaining cursor effects still need visual feedback in the user's terminal.
- Follow-up validation: 244 reporter, debugger, plugin and watch tests and 7 TAP regressions passed. The updated debug controls passed 41 focused tests; focused XO, TypeScript and diff checks passed with complexity warnings. A real pseudo-terminal run completed, retained worker output and restored the terminal after quitting.
- Latest validation: 321 reporter, debugger, plugin and watch tests passed, as did 101 TAP integration and reporter tests. Full XO and TypeScript checks passed; XO reported 25 warnings. The watch tests were updated for redirected `PASS` output and width-dependent command hints.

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
- Use an AVA title bar without the word “interactive”. The logo palette is muted purple `#4B4B77` and blush `#E0C7C1`; account for terminal contrast and monochrome. Use a breathing `● watching` indicator. A spinner communicates an active slow run; it settles to `✦` when ready, even after failures. Do not assume a new animation setting is required.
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
- During query entry and after Enter, arrow keys move between matches. Ordinary letters remain query text during entry, not movement commands. Escape returns to ordinary tree navigation. Retain the broader sift-style navigation discussed earlier, while avoiding conflicts with other Node ecosystem tools.

## Filters, reruns, and retained results

- Use **one editable filter set**, initialized from CLI file globs/paths and `--match` patterns. Edit it interactively using the same CLI syntax, including multiple patterns. Project configuration and unrelated CLI options still apply. Search navigates retained results; filters determine what runs.
- Show active filters. Confirming a changed filter starts a run. Changes made during a run coalesce into one follow-up run using the latest filters.
- `r` reruns the current filter set. In watch mode, ignore `r` during an active run and briefly indicate that a run is already in progress. This does not suppress file-change-triggered reruns.
- `a` runs everything, temporarily ignoring the editable filter set, then restores it. During a run, queue `a` for immediately afterward rather than trying to upgrade the current run. If a filter also changes before the current run ends, perform the all-tests run once and leave the latest filter active, without an extra immediate filtered run.
- Provide a separate rerun-selection command: rerun the selected test when it can be identified precisely, or the whole file when the file is selected. If exact selection is not possible, explain rather than silently broaden it. Temporarily override the editable filters for a selected result outside them, and restore the filters afterward.
- `f` reruns failing files. `u` updates snapshots after a confirmation that shows scope. Both are available only after the current run completes, rather than being queued during it.
- `w` toggles automatic watching, including during an ordinary run. Enabling observation defers follow-up execution until the active run finishes; disabling it leaves the browser and manual actions available.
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

These ideas were raised after the decision walkthrough. File-specific debugging and the internal watch monitor are now implemented; public IDE/plugin interfaces remain deliberately deferred. Do not confuse the debugger request below with the excluded running-test inspection research above.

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

Implemented choices: `d` is unavailable during an ordinary active run, starts debugging when idle, and disconnects from AVA when debugging is active. A loopback WebSocket gateway tracks actual remote attachment/disconnection and exposes Chrome-compatible discovery. Debug runs use a stable preferred port and respect the configured worker mode, with shutdown ordered after the release socket closes. For worker threads, a helper advertises the gateway port to VS Code's PID picker.

#### Existing debugger behavior checked

- `ava debug test.js` selects one test file and opens the worker inspector at `127.0.0.1:9229` by default. `--host` and `--port` override this; `--port=0` allocates an available port. Node advertises the actual WebSocket endpoint through worker stderr, which AVA forwards.
- The worker calls `inspector.open(port, host, true)`: it waits for the debugger's startup-resume handshake before loading the test file. `--break` adds a `debugger` statement immediately before that load. Required modules have already been loaded at this point.
- Debugging disables AVA's global timeout and exposes `test.meta.debugMode`. It does **not** automatically make tests serial; use `--serial` if needed.
- Without an already active main-process inspector, selecting anything other than one file bails before tests run. If the CLI process is already inspected, AVA sets debug mode and assumes its workers are also inspected by the external debugger; this path allows multiple files. The VS Code recipe describes the JavaScript Debug Terminal and a launch configuration for this.
- Integrated debug mode is rejected in CI and ordinary watch mode; TAP is unavailable in debug mode. Existing debug integration tests mostly cover these restrictions, with a separate test for `test.meta.debugMode` under an inspected CLI.
- A live probe on Node 26.15.0 ran `ava debug` against the existing slow reporter fixture with `--port=0 --timeout=50ms --verbose`. The worker advertised an allocated endpoint, produced no test output before attachment, accepted `Runtime.runIfWaitingForDebugger`, completed successfully despite taking longer than 50 ms, and preserved worker output. This checks the default worker path, not IDE auto-attachment or repeated debug reruns.

The implemented interactive workflow reuses that worker startup handshake rather than opening a CLI inspector. Its loopback gateway keeps the UI responsive and tracks attachment across each debug run.

### Monitoring panel

The user wants an interactive monitoring panel for AVA's internal watch diagnostics, particularly understanding which file changes trigger a run. `lib/watcher.js` currently emits `ava:watcher` debug messages covering detected and ignored changes, temporary files, compilation, dependency tracing, and rerun selection.

Diagnostics are captured separately from test logs while preserving the existing debug logger. `s` opens the panel; it retains the latest 1,000 sanitized diagnostic lines. The watch-transition integration test checks that an observed file change appears in this panel during the active run. Notices have their own review view rather than being hidden among diagnostics.

The panel could later expose plugin status, for example testcontainers container lifecycle and health. This is a future extension, not a request to implement a testcontainers plugin now.

### IDE integration

The user sees the shared results and interactive controls as a foundation for IDE plugins and agreed to intent-based commands. This is explicitly **not a blocker**: make small architectural allowances where practical, without requiring an IDE integration for this release. Keep the presentation independent of control and result data; investigate a small command abstraction reusable by terminal keys and IDE clients.

Prefer structured run/result/status events over parsing the human-readable output or ANSI redraw stream. The current internal experimental protocol in `types/plugin-protocol.d.ts` already supplies structured run messages to reporters, but supports only the reporter capability: it is not yet an external IDE control protocol. `worklog/plugin-protocol.md` discusses future controller and service capabilities.

Commands should describe intent and scope (rerun filters, run all, rerun selection, update snapshots, enter/leave watch, attach debugger), not keyboard letters. A shared dispatcher can enforce availability, queued actions, and temporary filter overrides without duplicating lifecycle logic. Intent-based commands are agreed; no public API or transport is approved. Monitoring data should likewise be reusable outside the terminal panel.
