import {Buffer} from 'node:buffer';
import process from 'node:process';

import test from '../../../entrypoints/main.js';

test('exits after writing', () => {
	process.stdout.write(Buffer.alloc(2 * 1024 * 1024, 0x78), () => {
		process.exit(1); // eslint-disable-line unicorn/no-process-exit
	});
	return new Promise(() => {});
});
