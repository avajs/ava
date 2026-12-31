import {Buffer} from 'node:buffer';
import {stripVTControlCharacters} from 'node:util';

export const attributionHint = 'Use createOutputStream(label) to attribute output to tests and hooks.';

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
