import {Buffer} from 'node:buffer';
import {stripVTControlCharacters} from 'node:util';

import figures from 'figures';

import {chalk} from '../chalk.js';

import colors from './colors.js';

export function formatWorkerOutput(results) {
	if (!results.output?.length) {
		return [];
	}

	const text = stripVTControlCharacters(Buffer.concat(results.output.map(({bytes, text}) => bytes ?? Buffer.from(text))).toString())
		.replaceAll(/\p{Control}/gu, character => character === '\n' ? '\n' : '');
	const lines = text.split('\n');
	if (lines.at(-1) === '') {
		lines.pop();
	}

	const omittedLines = Math.max(0, lines.length - 10);
	const formatted = [
		colors.title('Worker stdout & stderr'),
		chalk.white(`${figures.info} Use ${chalk.cyan('createOutputStream(label)')} to attribute output to tests and hooks.`),
	];
	if (results.outputElided > 0 || omittedLines > 0) {
		const omitted = [
			results.outputElided > 0 && `${results.outputElided} preceding bytes`,
			omittedLines > 0 && `${omittedLines} preceding lines`,
		].filter(Boolean).join(' and ');
		formatted.push(chalk.white(`${figures.warning} ${omitted} omitted. Use ${chalk.cyan('--write-worker-stdout')} and ${chalk.cyan('--write-worker-stderr')} to save full output.`));
	}

	return [...formatted, ...lines.slice(-10).map(line => colors.log(line))];
}

export default function formatOutput(chunks) {
	const groups = [];
	for (const {label, chunk, testFile} of chunks) {
		const previous = groups.at(-1);
		if (previous && previous.label === label && previous.testFile === testFile) {
			previous.chunks.push(Buffer.from(chunk));
		} else {
			groups.push({label, testFile, chunks: [Buffer.from(chunk)]});
		}
	}

	return groups.map(({label, testFile, chunks: parts}) => ({
		label: stripVTControlCharacters(label).replaceAll(/\p{Control}/gu, ''),
		testFile,
		text: Buffer.concat(parts).toString(),
	}));
}
