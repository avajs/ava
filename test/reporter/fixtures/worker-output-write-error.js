import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const originalOpen = fs.open;
fs.open = async (filename, ...args) => {
	const file = await originalOpen(filename, ...args);
	if (path.resolve(filename) === process.env.AVA_TEST_WORKER_OUTPUT) {
		file.write = async () => {
			throw Object.assign(new Error('simulated disk full'), {code: 'ENOSPC'});
		};
	}

	return file;
};
