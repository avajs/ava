# CLI

Translations: [Français](https://github.com/avajs/ava-docs/blob/main/fr_FR/docs/05-command-line.md)

```console
ava [<pattern>...]
ava debug [<pattern>...]
ava reset-cache

Commands:
  ava [<pattern>...]        Run tests                                  [default]
  ava debug [<pattern>...]  Activate Node.js inspector and run a single test
                            file
  ava reset-cache           Delete any temporary files and state kept by AVA,
                            then exit

Positionals:
  pattern  Select which test files to run. Leave empty if you want AVA to run
           all test files as per your configuration. Accepts glob patterns,
           directories that (recursively) contain test files, and file paths
           optionally suffixed with a colon and comma-separated numbers and/or
           ranges identifying the 1-based line(s) of specific tests to run
                                                                        [string]

Options:
      --version            Show version number                         [boolean]
      --color              Force color output                          [boolean]
      --config             Specific JavaScript file for AVA to read its config
                           from, instead of using package.json or ava.config.*
                           files
      --help               Show help                                   [boolean]
  -c, --concurrency        Max number of test files running at the same time
                           (default: CPU cores)                         [number]
      --fail-fast          Stop after first test failure               [boolean]
  -i, --interactive        Navigate results during and after the run   [boolean]
  -m, --match              Only run tests with matching title (can be repeated)
                                                                        [string]
      --no-worker-threads  Don't use worker threads                    [boolean]
      --node-arguments     Additional Node.js arguments for launching worker
                           processes (specify as a single string)       [string]
  -s, --serial             Run tests serially                          [boolean]
  -t, --tap                Generate TAP output                         [boolean]
  -T, --timeout            Set global timeout (milliseconds or human-readable,
                           e.g. 10s, 2m)                                [string]
  -u, --update-snapshots   Update snapshots                            [boolean]
  -v, --verbose            Show individual test results grouped by file [boolean]
  -w, --watch              Re-run tests when files change              [boolean]
      --write-worker-stdout Write complete worker stdout to a file     [string]
      --write-worker-stderr Write complete worker stderr to a file     [string]

Examples:
  ava
  ava test.js
  ava test.js:4,7-9
```

AVA searches for test files using the following patterns:

* `test.js`
* `src/test.js`
* `source/test.js`
* `**/test-*.js`
* `**/*.spec.js`
* `**/*.test.js`
* `**/test/**/*.js`
* `**/tests/**/*.js`
* `**/__tests__/**/*.js`

Files inside `node_modules` are *always* ignored. So are files starting with `_` or inside of directories that start with a single `_`. Additionally, files matching these patterns are ignored by default, unless different patterns are configured:

* `**/__tests__/**/__helper__/**/*`
* `**/__tests__/**/__helpers__/**/*`
* `**/__tests__/**/__fixture__/**/*`
* `**/__tests__/**/__fixtures__/**/*`
* `**/test/**/helper/**/*`
* `**/test/**/helpers/**/*`
* `**/test/**/fixture/**/*`
* `**/test/**/fixtures/**/*`
* `**/tests/**/helper/**/*`
* `**/tests/**/helpers/**/*`
* `**/tests/**/fixture/**/*`
* `**/tests/**/fixtures/**/*`

When using `npm test`, you can pass positional arguments directly `npm test test2.js`, but flags needs to be passed like `npm test -- --verbose`.

## Running tests with matching titles

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz.svg)](https://stackblitz.com/github/avajs/ava/tree/main/examples/matching-titles?file=test.js&terminal=test&view=editor)

The `--match` flag allows you to run just the tests that have a matching title. This is achieved with simple wildcard patterns. Patterns are case insensitive. See [`matcher`](https://github.com/sindresorhus/matcher) for more details.

Match titles ending with `foo`:

```console
npx ava --match='*foo'
```

Match titles starting with `foo`:

```console
npx ava --match='foo*'
```

Match titles containing `foo`:

```console
npx ava --match='*foo*'
```

Match titles that are *exactly* `foo` (albeit case insensitively):

```console
npx ava --match='foo'
```

Match titles not containing `foo`:

```console
npx ava --match='!*foo*'
```

Match titles starting with `foo` and ending with `bar`:

```console
npx ava --match='foo*bar'
```

Match titles starting with `foo` or ending with `bar`:

```console
npx ava --match='foo*' --match='*bar'
```

Note that a match pattern takes precedence over the `.only` modifier. Only tests with an explicit title are matched. Tests without titles or whose title is derived from the implementation function will be skipped when `--match` is used.

Here's what happens when you run AVA with a match pattern of `*oo*` and the following tests:

```js
test('foo will run', t => {
	t.pass();
});

test('moo will also run', t => {
	t.pass();
});

test.only('boo will run but not exclusively', t => {
	t.pass();
});
```

## Running tests at specific line numbers

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz.svg)](https://stackblitz.com/github/avajs/ava/tree/main/examples/specific-line-numbers?file=test.js&terminal=test&view=editor)

AVA lets you run tests exclusively by referring to their line numbers. Target a single line, a range of lines or both. You can select any line number of a test.

The format is a comma-separated list of `[X|Y-Z]` where `X`, `Y` and `Z` are integers between `1` and the last line number of the file.

This feature is only available from the command line.

### Running a single test

To only run a particular test in a file, append the line number of the test to the path or pattern passed to AVA.

Given the following test file:

`test.js`

```js
1: test('unicorn', t => {
2:   t.pass();
3: });
4:
5: test('rainbow', t => {
6:  t.fail();
7: });
```

Running `npx ava test.js:2` for would run the `unicorn` test. In fact you could use any line number between `1` and `3`.

### Running multiple tests

To run multiple tests, either target them one by one or select a range of line numbers. As line numbers are given per file, you can run multiple files with different line numbers for each file. If the same file is provided multiple times, line numbers are merged and only run once.

### Examples

Single line numbers:

```console
npx ava test.js:2,9
```

Range:

```console
npx ava test.js:4-7
```

Mix of single line number and range:

```console
npx ava test.js:4,9-12
```

Different files:

```console
npx ava test.js:3 test2.js:4,7-9
```

When running a file with and without line numbers, line numbers take precedence.

## Resetting AVA's cache

AVA maintains some temporary state. You can clear this state by running:

```console
npx ava reset-cache
```

This deletes all files in the `node_modules/.cache/ava` directory.

## Reporters

AVA uses a minimal human-readable reporter by default. It shows failures and test logs, with a progress indicator in terminals. The most recently displayed completion remains visible until another replaces it; when interaction is available, the `i` hint appears below it. Use `--verbose` to show individual tests and hooks grouped by test file. A final index lists failed tests by file and title, followed by any other failures. If the global timeout expires, AVA identifies tests and hooks known to have started and not finished; worker messages may still be in transit. CI always uses verbose human-readable output, even with `--no-verbose`. CI and piped output use labels such as `PASS`, `FAIL`, and `SKIP` and separate summary lines for easier searching. Piped output otherwise retains the configured verbosity. Slow test durations are shown only with `--serial`, since concurrent tests can affect each other's timings:

Notices are repeated at the end of the run. Known file paths in the report link to local files when the terminal supports hyperlinks; redirected output does not contain hyperlink control sequences. Your terminal and operating system decide whether and how to open a link. For example, Ghostty 1.4 on macOS blocks links to files classified as scripts, including JavaScript files.

Set `AVA_EDITOR_URL` to use an editor URL template instead of `file:` links:

```sh
AVA_EDITOR_URL='vscode://file{file}:{line}:{column}' npx ava
AVA_EDITOR_URL='txmt://open?url={url}&line={line}&column={column}' npx ava
```

`{file}` is the URL-encoded absolute file path, preserving path separators. `{url}` is the fully encoded `file:` URL for use as a query parameter. `{line}` and `{column}` use known source locations, or `1` when unavailable. The template must contain `{file}` or `{url}` and parse as an absolute URL. Terminal controls are stripped. Invalid templates are ignored with a notice; ordinary file links remain available. `javascript:`, `vbscript:`, `data:`, `blob:`, `about:`, `mailto:`, `tel:`, and `sms:` are rejected. Custom editor schemes may require confirmation from your terminal.

Known failures are marked with `⚑`.

<img src="../media/verbose-reporter.png" width="294">

Use `--interactive` (or `-i`) to navigate results as tests run and afterward. During an ordinary terminal run, press `i` to enter the same view. Move with the arrow keys, jump to the first or last item with Home / End, jump between tests with `{` / `}` or failures with `[` / `]`, and press Enter or Space to expand a file or result. Press `0` to collapse files, `1` to open files without test details, or `2` to open files and available test details. Jumps expand available details and close the previous result. Use Page Up / Page Down to scroll long details (on a Mac keyboard, try Fn + Up / Down). Movement stops automatic following; Escape resumes it, closing automatically opened details but keeping manually opened details. Press `?` for help; `?` or Escape closes it.

Type `/` to search names, logs, and errors without hiding results. With file or title filters active, search initially matches only results within those filters; Tab switches between those and all retained results, including results from earlier runs. Without filters, search always covers all retained results. Files containing matches open automatically, while other files collapse and unmatched items are dimmed. Arrows move between matches while entering the query and after Enter. After Enter, `{` / `}` also move between matches, while `[` / `]` move between matching failed tests. Ctrl+U clears the search and returns to query entry. Escape exits search and restores the previous tree state, including explicit expansion changes made during search. Press `o` for verbose output grouped by file, starting at the selected result, and again to return to the tree. Unattributed stdout/stderr is shown separately for the latest run, retaining at most 64 KiB and displaying the last 10 lines. Earlier worker output is discarded unless saved using the flags below. When interaction closes, retained results, current notices, and the summary are printed to terminal scrollback.

The default reporter shows the last 10 lines, up to 64 KiB, of combined worker stdout and stderr before the summary. Worker-supplied terminal controls are removed, and AVA styles the output. This applies when the report is redirected too. During debugging, worker output is written to stderr as it arrives.

Use `--write-worker-stdout=path` and/or `--write-worker-stderr=path` to save complete, unmodified worker streams as they arrive. Paths are relative to the current working directory. Files are overwritten once when AVA starts, and subsequent watch runs append to them. Passing the same file for both flags combines the streams in the order AVA receives them; parallel workers and separate streams can arrive in a different order than they were written. AVA exits with an error if it cannot open or write a requested file. These files can grow without limit and may contain terminal controls or sensitive information.

AVA waits for worker output streams to close before completing the run. Subprocesses that inherit those streams must close their copies as well.

Prefer [`createOutputStream(label)`](02-execution-context.md#labeled-output-streams), and configure loggers or libraries to write to it, so their output is attributed to the responsible test or hook. TAP and other reporters control their own presentation of worker output.

Watch mode requires terminal stdin and stdout and uses the shared interactive controller. The old Enter-based commands and line-oriented fallback have been removed. Redirecting stderr remains supported.

The search footer distinguishes the highlighted search term from its labeled scope. In narrow terminals, the term is shortened so the scope remains visible. Result search excludes notices; use `n` to review them separately. Snapshot-update confirmation highlights the action, scope, and confirmation keys.

The output view keeps its position on the same result as earlier files receive new results.

In terminals with hyperlink support, each source-excerpt line is clickable in regular output, expanded results, and the output view. Editor URL templates receive that line's number and column 1. Redirected output and copied Markdown do not contain terminal hyperlink controls.

Copied Markdown starts with a status-appropriate title, followed by the project's base path and a statement that relative paths are relative to it. A selected passed test is not titled as a failure; copying all failures starts with `# AVA failed tests`. The rerun instruction identifies the command's working directory, without a separate rerun heading. File paths and assertion names use inline code; test titles and other section headings use plain text. Difference sections put the actual/expected legend above the fenced diff. Stacks remain fenced, with file paths relative to the stated base; terminal stack links use absolute targets behind their visible labels.

Press `y` to copy the selected test block, or all results in a selected file. Press `Y` to copy all retained failures, including hook and file diagnostics. The Markdown heading reflects the copied content, so a selected passing test is not labeled as failed; copying all failures uses `# AVA failed tests`. Copies start with an instruction and a fenced command to rerun the corresponding files with the other CLI options and test arguments. Each file has one heading, with nested test headings, stale indicators, and separate sections for logs, labeled output, errors, diffs, excerpts, and stacks. These sections use code fences rather than terminal gutters. The command omits interactive/watch mode and title filters so file-level failures can be reproduced. Copying is available during a run and in the output view. It uses OSC 52 terminal clipboard requests; terminal support, permissions, and size limits apply, so AVA reports the request rather than claiming the clipboard was updated. Copied text has terminal controls removed.

Press `p` to edit file patterns or `t` to edit title patterns. The editor shows the current patterns; Ctrl+U empties the input, and Enter with an empty input clears that filter. Escape cancels editing. These replace the corresponding CLI filters and accept multiple space-separated patterns; quote patterns containing spaces. File patterns support the CLI's line-number syntax. Confirming changes starts a run, or coalesces them into one follow-up during an active run. `r` reruns these filters; `a` runs everything once without changing them and can be queued during a run. After a run, `R` reruns the selected test or file, `f` reruns failing files, `u` confirms a snapshot update for the current filters with Enter, and `K` clears retained results without rerunning. Other configuration and CLI options still apply.

Press `w` to toggle watching. Enabling it starts observation immediately; reruns wait for the current run to finish. Disabling it leaves the browser open, stops automatic reruns, and lets the active run finish. Manual reruns remain available. During a run, `q` returns to inline output without aborting, and `i` can re-enter. In watch mode, `q` also stops watching and drops queued reruns. After an ordinary interactive run, `q` exits with the most recent run's status. Ctrl+C interrupts immediately, restores the terminal, and prints a copyable invocation with the edited filters, other CLI options, and test arguments after `--`. The invocation uses `npx ava`, `pnpm exec ava`, or `yarn exec ava` according to the package manager named in the project's `package.json` under `devEngines.packageManager`, quietly falling back to `npx ava` when a supported manager cannot be determined. Interactive mode requires terminal input and output and is unavailable in CI and with reporter plugins that claim stdout.

After a run, `d` debugs the selected test or file, temporarily overriding the run filters. For a test, AVA runs only that test and pauses at its callback after setup hooks; for a file, it pauses in AVA before loading the file. Skipped and todo tests cannot be debugged individually. AVA displays the PID and loopback inspector host and port, requests that the terminal copy the PID to the clipboard, and waits for debugger attachment before loading the file. Clipboard support depends on the terminal. Attach using [VS Code or Chrome](./recipes/debugging-with-vscode.md#attaching-to-an-interactive-debug-run), or [JetBrains and other Node.js inspector clients](./recipes/debugging-with-webstorm.md#attaching-to-an-interactive-debug-run). Press `c` to continue if attachment is not detected, then resume in the debugger if paused. If no debugger attaches, the debug session closes when the run finishes. Escape leaves the debugger view without disconnecting; `e` reopens it while waiting. During debugging, `d` disconnects instead; a remote disconnect also releases the run. Automatic watch reruns pause until disconnect, then accumulated changes produce one catch-up run. Press `s` to view status and internal watch diagnostics.

AVA sets a temporary breakpoint at the callback's source location when available, falling back to a function breakpoint. It does not modify the source file, and the breakpoint may not appear in the debugger's breakpoint list. If AVA cannot set it, for example on a proxy function, it reports a warning and runs the test without that breakpoint.

Core and plugin notices are kept separately from test results. Unread notices are counted under the title; press `n` to review their full text, and Escape to return. Symbols indicate severity, and plugin notices name their source. The indicator clears when notices are reviewed, and reappears for new or changed notices. Reviewed notices remain available with `n` and in the output view. New notices do not move the selected test or change test counts. Clearing results with `K` does not clear notices.

Outside interaction, notices print as they arrive, safely around terminal progress. A reporter plugin that owns stdout receives notices and renders them itself; TAP displays them as comments. Pending notices can appear on stderr alongside a startup error. Session notices survive reruns; run and file notices expire at the next run. Repeated identical notices are suppressed, while publishing a changed notice with the same source and ID replaces its retained text. Notice severity alone does not make a test fail.

### TAP reporter

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz.svg)](https://stackblitz.com/github/avajs/ava/tree/main/examples/tap-reporter?file=test.js&terminal=test&view=editor)

AVA supports the TAP format and thus is compatible with [any TAP reporter](https://github.com/sindresorhus/awesome-tap#reporters). Use the `--tap` flag to enable TAP output.

```console
$ npx ava --tap | npx tap-nyan
```

<img src="../media/tap-reporter.png" width="420">

The final plan and `# tests` summary count all emitted test points, including skipped tests, TODOs, and lifecycle failures. TODOs are reported separately as `# todo`, not included in `# fail`.

Timeouts and unexpected `process.exit()` calls produce failing points even when no tests are pending. Shared-worker failures also produce failing points with their error diagnostics.

Please note that the TAP reporter is unavailable when using [watch mode](./recipes/watch-mode.md).

## Node arguments

The `--node-arguments` argument may be used to specify additional arguments for launching worker processes. These are combined with the `nodeArguments` configuration and any arguments passed to the `node` binary when starting AVA.

**Only pass trusted values.**

Specify the arguments as a single string:

```console
npx ava --node-arguments="--throw-deprecation --zero-fill-buffers"
```

**Only pass trusted values.**
