# Debugging tests with WebStorm

Translations: [Français](https://github.com/avajs/ava-docs/blob/main/fr_FR/docs/recipes/debugging-with-webstorm.md)

You can debug AVA tests in [WebStorm](https://www.jetbrains.com/webstorm/) by starting AVA's Node.js inspector and attaching WebStorm to it. The same approach works with other JetBrains IDEs that support attaching to Node.js.

## Debug a specific test file

Set breakpoints in your test file or the code it exercises.

Then start AVA in debug mode with the `--break` flag so it waits for the debugger before loading the test file:

```console
npx ava debug --break test.js
```

`ava debug` runs a single test file and disables AVA's test timeout while debugging. The inspector listens on `127.0.0.1:9229` by default.

In WebStorm, select **Run → Edit Configurations**, add an **Attach to Node.js/Chrome** configuration, and set:

- **Host**: `127.0.0.1`
- **Port**: `9229`

Start the attach configuration. Execution continues once WebStorm connects, and WebStorm stops at your breakpoints.

## Use a different port

You can change the inspector host and port:

```console
npx ava debug --break --host 127.0.0.1 --port 9230 test.js
```

Update the port in the WebStorm attach configuration to match.
