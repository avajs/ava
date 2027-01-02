import {spawn} from 'node:child_process';
import {once} from 'node:events';
import process from 'node:process';

import test from '../../../entrypoints/main.js';

test('exits with a subprocess still writing', async () => {
	const child = spawn(process.execPath, ['-e', 'process.send("ready"); setTimeout(() => process.stdout.write("late output"), 250)'], {
		stdio: ['ignore', 'inherit', 'ignore', 'ipc'],
	});
	child.unref();
	await once(child, 'message');
	process.exit(1); // eslint-disable-line unicorn/no-process-exit
});
