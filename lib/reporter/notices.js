import path from 'node:path';
import {stripVTControlCharacters} from 'node:util';

import figures from 'figures';

import {chalk} from '../chalk.js';

function sanitizeMessage(message) {
	const clean = value => stripVTControlCharacters(value)
		.replaceAll(/\p{Control}/gu, character => character === '\n' || character === '\t' ? character : '');
	if (chalk.level === 0) {
		return clean(message);
	}

	// eslint-disable-next-line regexp/no-control-character
	const sgr = new RegExp(String.raw`${String.fromCodePoint(0x1B)}\[[\d:;]*m`, 'g');
	let text = '';
	let offset = 0;
	for (const match of message.matchAll(sgr)) {
		text += clean(message.slice(offset, match.index)) + match[0];
		offset = match.index + match[0].length;
	}

	text += clean(message.slice(offset));
	return offset === 0 ? text : text + '\u{1B}[0m';
}

export function formatNotice(notice, projectDir) {
	const color = {info: chalk.blue, warning: chalk.yellow, error: chalk.red}[notice.level];
	const symbol = {info: figures.info, warning: figures.warning, error: figures.cross}[notice.level];
	const file = notice.scope.type === 'file' ? notice.scope.testFile : undefined;
	const location = file ? ` [${projectDir ? path.relative(projectDir, file) : file}]` : '';
	const source = notice.source === 'ava' ? '' : notice.source;
	const context = `${source}${location}`.trimStart();
	const safeContext = stripVTControlCharacters(context).replaceAll(/\p{Control}/gu, '');
	const text = `${safeContext ? `${safeContext}: ` : ''}${sanitizeMessage(notice.message)}`;
	return `${color(symbol)} ${text}`;
}
