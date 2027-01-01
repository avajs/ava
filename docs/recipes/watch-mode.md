# Watch mode

Translations: [Français](https://github.com/avajs/ava-docs/blob/main/fr_FR/docs/recipes/watch-mode.md), [Italiano](https://github.com/avajs/ava-docs/blob/main/it_IT/docs/recipes/watch-mode.md), [Русский](https://github.com/avajs/ava-docs/blob/main/ru_RU/docs/recipes/watch-mode.md), [简体中文](https://github.com/avajs/ava-docs/blob/main/zh_CN/docs/recipes/watch-mode.md)

AVA comes with an intelligent watch mode. It watches for files to change and runs just those tests that are affected.

## Running tests with watch mode enabled

You can enable watch mode using the `--watch` or `-w` flags:

```console
$ npx ava --watch
```

The TAP reporter and the legacy `ava debug --watch` combination are unavailable. The interactive result browser supports test- and file-specific debugging as described below.

## Requirements

Watch mode requires terminal stdin and stdout. Piped input and redirected stdout are unsupported. CI and reporter plugins that claim stdout are unsupported.

AVA uses `fs.watch()`. Support for `recursive` mode is required. Note that this has only become available on Linux since Node.js 20. [Other caveats apply](https://nodejs.org/api/fs.html#caveats), for example this won't work well on network filesystems and Docker host mounts.

## Ignoring changes

By default AVA watches for changes to all files, except for those with `.snap.md` or `.tsbuildinfo` extensions, `ava.config.*` and files in [certain directories](https://github.com/novemberborn/ignore-by-default/blob/master/index.js) as provided by the [`ignore-by-default`] package.

You can configure additional patterns for files to ignore in the [`ava` section of your `package.json`, or `ava.config.*` file][config], using the `ignoreChanges` key within the `watchMode` object:

```js
export default {
	watchMode: {
		ignoreChanges: ['coverage'],
	},
};
```

If your tests write to disk they may trigger the watcher to rerun your tests. Configuring additional ignore patterns helps avoid this.

### Filter tests while watching

In a terminal, watch mode displays an interactive result browser while tests run and between runs:

```console
npx ava --watch
```

Move with the arrow keys, jump to the first or last item with Home / End, jump between tests with `{` / `}` or failures with `[` / `]`, and press Enter or Space to expand a file or result. Press `0` to collapse files, `1` to open files without test details, or `2` to open files and available test details. Jumps open available details and close the previous result. Page Up / Page Down scroll long details. Movement stops following new results; Escape resumes it, closing automatically opened details while preserving manually opened ones. Type `/` to search names, logs, and errors without hiding results. When file or title filters are active, Tab switches between matching results within those filters and all retained results, including earlier runs. Files with matches open automatically; others collapse, and unmatched items are dimmed. After Enter, arrows and `{` / `}` navigate matches; `[` / `]` visit matching failed tests. Ctrl+U clears the query. Escape exits search and restores the previous tree state, including explicit expansion changes. Press `?` for help; `?` or Escape closes it.

Press `o` for verbose output grouped by file, starting at the selected result. Arrow keys and Page Up / Page Down scroll this view; `o` returns to the same tree selection. Unattributed output is kept separately for the latest run, retaining at most 64 KiB and displaying the last 10 lines. When interaction closes, retained results, current notices, and the summary are printed to terminal scrollback. Use [`--write-worker-stdout` and `--write-worker-stderr`](../05-command-line.md) to save full worker output across watch runs. Use [`createOutputStream(label)`](../02-execution-context.md#labeled-output-streams) to attribute logger and library output to tests and hooks.

Press `p` to edit file patterns or `t` to edit title patterns, replacing the corresponding CLI filters. Both accept multiple space-separated patterns; quote patterns containing spaces. Confirming a filter starts a run, or coalesces edits into one follow-up during an active run. `r` reruns the filters and is ignored during a run. `a` temporarily runs everything, queuing it if necessary without discarding filters. After a run, `R` reruns the selected test or file, `f` reruns failing files, `u` confirms snapshot updates for the current filters with Enter, and `K` clears retained results without rerunning. Press `y` to copy the selected result or file, or `Y` to copy all retained failures.

`q` stops watching and drops queued reruns but lets an active run finish inline; `i` can re-enter interaction until it finishes. Ctrl+C immediately interrupts and prints a copyable invocation after restoring the terminal. Results not rerun remain visible and counted as stale; partially rerun and incomplete files are identified separately.

`w` toggles automatic watching without leaving the browser. Turning it off keeps the active run and manual rerun commands available. Turning it on again starts observing changes immediately, including during a manual run.

## Dependency tracking

AVA tracks which source files your test files depend on. If you change such a dependency only the test file that depends on it will be rerun. AVA will rerun all tests if it cannot determine which test file depends on the changed source file.

Dependency tracking works for static `import` syntax, as supported by [@vercel/nft](https://github.com/vercel/nft). `import()` is supported but dynamic paths such as `import(myVariable)` are not.

Files accessed using the `fs` module are not tracked.

## Watch mode and CI

If you run AVA in your CI with watch mode, the execution will exit with an error (`Error : Watch mode is not available in CI, as it prevents AVA from terminating.`). AVA will not run with the `--watch` (`-w`) option in CI, because CI processes should terminate, and with the `--watch` option, AVA will never terminate.

## Manually rerunning all tests

Press <kbd>a</kbd> to rerun all tests once.

## Updating snapshots

Press <kbd>u</kbd> and confirm to update snapshots for the current filters.

## Debugging

After a run, select a file or one of its tests and press <kbd>d</kbd>. AVA ignores the editable filters for this run. Selecting a test runs only that test and pauses at its callback after setup; selecting a file pauses in AVA before loading it. Skipped and todo tests cannot be debugged individually. The attachment panel shows the worker's loopback inspector host/port, with discovery supported for Chrome DevTools. No tests load until the debugger attaches. Debugging disables the ordinary timeout but does not make tests serial.

While debugging, the title bar changes from watching to debugging. Other reruns are blocked, but file changes are still tracked. Disconnect remotely or press <kbd>d</kbd> again to release the debug run; accumulated changes produce one catch-up run afterward.

Press <kbd>s</kbd> to view status and watch diagnostics in the monitoring panel. These explain which changes trigger reruns. Escape closes monitoring or the output view. Unread notices are counted under the title; press <kbd>n</kbd> to review them. The same diagnostics can be written to stderr:

```console
$ DEBUG=ava:watcher npx ava --watch
```

[`ignore-by-default`]: https://github.com/novemberborn/ignore-by-default
[config]: ../06-configuration.md
