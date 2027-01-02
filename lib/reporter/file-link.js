import path from 'node:path';
import process from 'node:process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {stripVTControlCharacters} from 'node:util';

import StackUtils from 'stack-utils';
import {createSupportsHyperlinks} from 'supports-hyperlinks';

const cwd = process.cwd();
const stackUtils = new StackUtils({cwd});
export const safePath = value => stripVTControlCharacters(value).replaceAll(/\p{Control}/gu, '');
const rejectedProtocols = new Set(['javascript:', 'vbscript:', 'data:', 'blob:', 'about:', 'mailto:', 'tel:', 'sms:']); // eslint-disable-line no-script-url
const supportedPlaceholders = new Set(['{file}', '{url}', '{line}', '{column}']);
let editorUrl;

export function configureEditorUrl(template, onInvalid) {
	editorUrl = undefined;
	if (template === undefined) {
		return;
	}

	try {
		const clean = safePath(template);
		if (!/\{(?:file|url)\}/u.test(clean)) {
			throw new TypeError('The template must contain {file} or {url}.');
		}

		if (!/^[a-z][\d+\-.a-z]*:/iu.test(clean)) {
			throw new TypeError('The template must have an explicit URL protocol.');
		}

		const placeholders = clean.match(/\{[^{}]*\}/gu) ?? [];
		if (placeholders.some(value => !supportedPlaceholders.has(value))) {
			throw new TypeError('Only {file}, {url}, {line}, and {column} placeholders are supported.');
		}

		const render = (file, line = 1, column = 1) => {
			const url = pathToFileURL(file);
			const values = {
				file: url.pathname, url: encodeURIComponent(url.href), line: String(line), column: String(column),
			};
			const expanded = clean.replaceAll(/\{(?<name>file|url|line|column)\}/gu, (_, name) => values[name]);
			return new URL(expanded);
		};

		const sample = render(path.resolve('ava editor template.js'));

		if (rejectedProtocols.has(sample.protocol)) {
			throw new TypeError(`The ${sample.protocol} protocol is not an editor URL protocol.`);
		}

		editorUrl = (file, line, column) => render(file, line, column).href;
	} catch (error) {
		if (!(error instanceof TypeError)) {
			throw error;
		}

		onInvalid(`Ignoring AVA_EDITOR_URL: ${safePath(error.message)}`);
	}
}

export function fileLink(file, text, stream, location = {}) {
	if (!stream?.isTTY || !createSupportsHyperlinks(stream)) {
		return text;
	}

	let absolute;
	if (file.startsWith('file://')) {
		try {
			absolute = fileURLToPath(file);
		} catch (error) {
			if (error instanceof TypeError || error instanceof URIError) {
				return text;
			}

			throw error;
		}
	} else {
		absolute = file;
	}

	if (!path.isAbsolute(absolute)) {
		return text;
	}

	const target = editorUrl ? editorUrl(absolute, location.line, location.column) : pathToFileURL(absolute).href;
	return `\u{1B}]8;;${target}\u{1B}\\${text}\u{1B}]8;;\u{1B}\\`;
}

export function stackFrame(line, stack) {
	const clean = stripVTControlCharacters(line).trim().replace(/^(?:│\s*)?(?:›\s*)?(?:at )?/u, '');
	const location = stackUtils.parseLine(`    at ${clean}`);
	if (!location?.file || location.file.includes('<anonymous>')) {
		return undefined;
	}

	let {file} = location;
	if (file.startsWith('file://')) {
		try {
			file = fileURLToPath(file);
		} catch (error) {
			if (error instanceof TypeError || error instanceof URIError) {
				return undefined;
			}

			throw error;
		}
	} else if (!path.isAbsolute(file)) {
		if (/^[a-z][\d+\-.a-z]*:/iu.test(file)) {
			return undefined;
		}

		file = path.resolve(cwd, file);
	}

	if (stack !== undefined && !stack.split('\n').some(original => {
		if (!/^\s*at /u.test(stripVTControlCharacters(original))) {
			return false;
		}

		const frame = stackFrame(original);
		return frame?.file === file && frame.line === location.line && frame.column === location.column;
	})) {
		return undefined;
	}

	const label = [file, file.replaceAll('\\', '/'), location.file]
		.map(value => `${value}:${location.line}:${location.column}`)
		.find(value => line.includes(value));
	return label ? {...location, file, label} : undefined;
}

export function linkStackLine(line, stream, stack) {
	if (!stream?.isTTY) {
		return line;
	}

	const frame = stackFrame(line, stack);
	return frame ? line.replace(frame.label, () => fileLink(frame.file, frame.label, stream, frame)) : line;
}
