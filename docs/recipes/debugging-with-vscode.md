# Debugging tests with Visual Studio Code

Translations: [Français](https://github.com/avajs/ava-docs/blob/main/fr_FR/docs/recipes/debugging-with-vscode.md)

You can debug your tests using [Visual Studio Code](https://code.visualstudio.com/).

## Attaching to an interactive debug run

Select a test or file in AVA's interactive view and press `d`. A selected test
pauses at its callback after setup; a selected file pauses before it is loaded.

Run **Debug: Attach to Node Process** from VS Code's Command Palette, search
for the PID shown by AVA, and select it. AVA also requests that your terminal
copy the PID to the clipboard; support depends on your terminal. For a test
running in a worker thread, the PID identifies an AVA helper that directs
VS Code to the thread's debugger.

Alternatively, add a Node.js attach configuration to `.vscode/launch.json`,
using the host and port shown by AVA, and start it:

```json
{
  "type": "node",
  "request": "attach",
  "name": "Attach to AVA",
  "address": "127.0.0.1",
  "port": 9229
}
```

Change the port if AVA displays a different one.

Alternatively, open `chrome://inspect/#devices` in Chrome and select
**inspect** for **AVA** under Remote Target (the name includes the
test title when one is selected, and the URL identifies the file). AVA normally uses
Chrome's default port, 9229. If another debugger already occupies that port,
AVA uses 9230 instead; add `127.0.0.1:9230` under **Configure** once to
discover it. If both ports are unavailable, stop another debugger and retry.
Only local processes can connect, but an inspector connection grants access to
the test process. On macOS, press `o` in AVA's debugger view to open the
Chrome page directly.

If AVA does not detect the connection, press `c` in the debugger view to
continue; if execution is paused, resume it in the debugger. Press `d` to
disconnect when finished. Escape leaves the debugger view without
disconnecting; press `e` to show it again while waiting.

## Debugging with the debug terminal

You can use VS Code's “JavaScript Debug Terminal” to automatically debug AVA run on the command-line.

1. From the Command Palette (<kbd>F1</kbd> or <kbd>command + shift + p</kbd> / <kbd>control + shift + p</kbd>), run `Debug: JavaScript Debug Terminal`
2. Run `npx ava` in the terminal

## Creating a launch configuration

Alternatively you can create a launch configuration, which makes it easier to debug individual test files.

1. Open a workspace for your project.
1. In the sidebar click the *Debug* handle.
1. Create a `launch.json` file.
1. Select the Node.js environment.
1. Add following to the `configurations` array and save changes:

  ```json
  {
    "type": "node",
    "request": "launch",
    "name": "Debug AVA test file",
    "program": "${workspaceFolder}/node_modules/ava/entrypoints/cli.js",
    "args": [
      "${file}"
    ],
    "outputCapture": "std",
    "console": "integratedTerminal", // optional
    "skipFiles": [
      "<node_internals>/**/*.js"
    ]
  }
  ```

### Using the debugger

Open the file(s) you want to debug. You can set breakpoints or use the `debugger` keyword.

Now, *with a test file open*, from the *Debug* menu run the *Debug AVA test file* configuration.

### Debugging precompiled tests

If you compile your test files into a different directory, and run the tests *from* that directory, the above configuration won't work.

Assuming the names of your test files are unique you could try the following configuration instead. This assumes the compile output is written to the `build` directory. Adjust as appropriate:


```json
{
  "type": "node",
  "request": "launch",
  "name": "Debug AVA test file",
  "program": "${workspaceFolder}/node_modules/ava/entrypoints/cli.js",
  "args": [
    "build/**/${fileBasenameNoExtension}.*"
  ],
  "outputCapture": "std",
  "console": "integratedTerminal", // optional
  "skipFiles": [
    "<node_internals>/**/*.js"
  ]
}
```

### Using Yarn PnP (Plug'n'Play)

As [Yarn's PnP (Plug'n'Play)](https://yarnpkg.com/features/pnp) installation strategy does not produce a `node_modules` folder, the `ava` binary must be called using `yarn run`:

```json
{
  "type": "node",
  "request": "launch",
  "name": "Debug AVA test file",
  "runtimeExecutable": "yarn",
  "runtimeArgs": ["run", "ava"],
  "args": ["${file}"],
  "outputCapture": "std",
  "console": "integratedTerminal", // optional
  "skipFiles": [
    "<node_internals>/**/*.js"
  ]
}
```

## Serial debugging

By default AVA runs tests concurrently. This may complicate debugging. Instead make sure AVA runs only one test at a time.

*Note that, if your tests aren't properly isolated, certain test failures may not appear when running the tests serially.*

If you use the debug terminal make sure to invoke AVA with `npx ava --serial`.

Or, if you're using a launch configuration, add the `--serial` argument:

```json
{
  "type": "node",
  "request": "launch",
  "name": "Debug AVA test file",
  "program": "${workspaceFolder}/node_modules/ava/entrypoints/cli.js",
  "args": [
    "--serial",
    "${file}"
  ],
  "outputCapture": "std",
  "console": "integratedTerminal", // optional
  "skipFiles": [
    "<node_internals>/**/*.js"
  ]
}
```
