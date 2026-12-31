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

// Before stack-utils cleans the stack, convert file URLs under the working directory to sanitized file paths. Otherwise
// cwd shortening can leave an invalid relative path after file://. Unparseable URLs are left unchanged. Returns an
// array of trimmed, non-empty lines, or [] for an empty stack. The error message preceding the first frame is omitted,
// since it's reported separately.
export default function beautifyStack(stack) {
	if (!stack) {
		return [];
	}

	const stackLines = stack.split('\n');
	const firstFrame = stackLines.findIndex(line => /^\s+at\s/.test(line));
	const lines = stackLines.slice(Math.max(0, firstFrame)).map(line => {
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
