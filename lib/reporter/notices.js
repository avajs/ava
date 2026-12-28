import path from 'node:path';
import {stripVTControlCharacters} from 'node:util';

import figures from 'figures';

import {chalk} from '../chalk.js';

export function formatNotice(notice, projectDir) {
	const color = {info: chalk.blue, warning: chalk.yellow, error: chalk.red}[notice.level];
	const symbol = {info: figures.info, warning: figures.warning, error: figures.cross}[notice.level];
	const file = notice.scope.type === 'file' ? notice.scope.testFile : undefined;
	const location = file ? ` [${projectDir ? path.relative(projectDir, file) : file}]` : '';
	const text = stripVTControlCharacters(`${notice.source}${location}: ${notice.message}`)
		.replaceAll(/\p{Control}/gu, character => character === '\n' || character === '\t' ? character : '');
	return `${color(symbol)} ${text}`;
}
