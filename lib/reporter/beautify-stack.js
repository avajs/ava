import path from 'node:path';
import process from 'node:process';
import {fileURLToPath, pathToFileURL} from 'node:url';

import StackUtils from 'stack-utils';

import {safePath} from './file-link.js';

const internalDirectories = [
	new URL('../', import.meta.url),
	new URL('../../entrypoints/', import.meta.url),
];
const internalPaths = internalDirectories.flatMap(directory => [
	directory.href,
	fileURLToPath(directory).replaceAll('\\', '/'),
]).map(directory => directory.replaceAll(/[$()*+.?[\\\]^{|}]/g, String.raw`\$&`));

const cwd = process.cwd();
const cwdUrl = pathToFileURL(path.join(cwd, path.sep)).href;
const stackUtils = new StackUtils({
	cwd,
	ignoredPackages: [
		'@ava/typescript',
		'ava',
	],
	internals: [
		new RegExp(String.raw`(?:\(|\s)(?:${internalPaths.join('|')})[^\n]+:\d+:\d+\)?$`),
		...StackUtils.nodeInternals(),
	],
});

/*
 * Given a string value of the format generated for the `stack` property of a
 * V8 error object, return a string that contains only stack frame information
 * for frames that have relevance to the consumer.
 *
 * For example, given the following string value:
 *
 * ```
 * Error
 *     at inner (/home/ava/ex.js:7:12)
 *     at /home/ava/ex.js:12:5
 *     at outer (/home/ava/ex.js:13:4)
 *     at Object.<anonymous> (/home/ava/ex.js:14:3)
 *     at Module._compile (module.js:570:32)
 *     at Object.Module._extensions..js (module.js:579:10)
 *     at Module.load (module.js:487:32)
 *     at tryModuleLoad (module.js:446:12)
 *     at Function.Module._load (module.js:438:3)
 *     at Module.runMain (module.js:604:10)
 * ```
 *
 * ...this function returns the following string value:
 *
 * ```
 * inner (/home/ava/ex.js:7:12)
 * /home/ava/ex.js:12:5
 * outer (/home/ava/ex.js:13:4)
 * Object.<anonymous> (/home/ava/ex.js:14:3)
 * Module._compile (module.js:570:32)
 * Object.Module._extensions..js (module.js:579:10)
 * Module.load (module.js:487:32)
 * tryModuleLoad (module.js:446:12)
 * Function.Module._load (module.js:438:3)
 * Module.runMain (module.js:604:10)
 * ```
 */
export default function beautifyStack(stack) {
	if (!stack) {
		return [];
	}

	// Shortening a file URL directly would leave a relative path after file://.
	const lines = stack.split('\n').map(line => {
		const file = stackUtils.parseLine(line)?.file;
		if (!file?.startsWith(cwdUrl)) {
			return line;
		}

		try {
			return line.replace(file, () => safePath(fileURLToPath(file)));
		} catch (error) {
			if (error instanceof TypeError || error instanceof URIError) {
				return line;
			}

			throw error;
		}
	});

	return stackUtils.clean(lines)
		.trim()
		.split('\n')
		.map(line => line.trim())
		.filter(line => line !== '');
}
