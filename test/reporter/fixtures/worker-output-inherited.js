import {spawn} from 'node:child_process';
import process from 'node:process';

import test from '../../../entrypoints/main.js';

test('exits with a subprocess still writing', () => {
	spawn(process.execPath, ['-e', 'setTimeout(() => process.stdout.write("late output"), 250)'], {
		stdio: ['ignore', 'inherit', 'ignore'],
	}).unref();
	process.exit(1); // eslint-disable-line unicorn/no-process-exit
});
