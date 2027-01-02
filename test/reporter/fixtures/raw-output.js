import process from 'node:process';

import test from '../../../entrypoints/main.js';

test('raw output', t => {
	process.stdout.write('a'.repeat(100_000));
	process.stderr.write('b'.repeat(100_000));
	t.pass();
});
