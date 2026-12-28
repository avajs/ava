# Debugging tests with WebStorm

Translations: [Français](https://github.com/avajs/ava-docs/blob/main/fr_FR/docs/recipes/debugging-with-webstorm.md)

## Attaching to an interactive debug run

In AVA's interactive view, select a test or test file and press `d`. AVA pauses
at the selected test's callback after setup, or before loading a selected file.
In WebStorm or another JetBrains IDE with the JavaScript debugger:

1. Open **Run → Edit Configurations**, add an **Attach to Node.js/Chrome**
   configuration, and enter the host and port shown by AVA.
2. Start the configuration with **Debug** and continue in the IDE if execution
   is paused.

AVA normally uses `127.0.0.1:9229`; if that port is occupied, it uses
`127.0.0.1:9230`. Use the actual port shown in the debugger view. If AVA
does not detect the connection, press `c` in that view to continue. Press `d`
to disconnect, or Escape to leave the view without disconnecting.

Other Node.js inspector clients can use the same host and port. If a client
requires a WebSocket URL instead, open `http://<host>:<port>/json/list` and use
the `webSocketDebuggerUrl` value. The endpoint grants access to the test
process; share it only with trusted debuggers.

## Legacy launch configurations

**The following launch instructions are outdated.**

## Setup using Node.js

Add a new *Node.js Run/Debug configuration*: select `Edit Configurations...` from the dropdown list on the top right, then click `+` and select *Node.js*.

In the `JavaScript file` field specify the path to AVA in the project's `node_modules` folder: `node_modules/.bin/ava` on macOS and Linux or `node_modules/.bin/ava.cmd` on Windows.

In the `Application parameters` pass the CLI flags you're using and the test files you would like to debug, for example `--verbose test.js`.

In the `Node parameters`, pass the `--inspect-brk` flag to enable the Node inspector.

Save the configuration.

## Setup using npm

Execute `npx @ava/init` in your project directory to add AVA to your `package.json`.

Your `package.json` will look something like this:

```json
{
	"name": "awesome-package",
	"scripts": {
		"test": "ava"
	},
	"devDependencies": {
		"ava": "^1.0.0"
	}
}
```

Add a new *npm Run/Debug configuration*: select `Edit Configurations...` from the dropdown list on the top right, then click `+` and select *npm*.

Use the following configuration parameters:

- `package.json`: Path to your project's `package.json` file
- `Command`: `test`

Your IDE will then execute `npm run test` and thus call `node_modules/.bin/ava` and the AVA-configuration you have specified in your package.json.

In the `Node parameters`, pass `--inspect-brk`.

Don't forget to select a Node.js interpreter.

Save the configuration.

## Debug

Set breakpoints in the code.

Hit the green `Debug` button next to the list of configurations on the top right. The *Debug tool window* will appear. Once the breakpoint is hit, you can evaluate variables and step through the code. When debugging multiple test files, you can switch between the processes using the dropdown in the Frames pane.
