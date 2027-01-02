import process from 'node:process';
import {setTimeout as delay} from 'node:timers/promises';

import test from '../../../entrypoints/main.js';

test('slow interactive test', async t => {
	t.log('pending log marker');
	await delay(200);
	process.stdout.write('worker output marker\n');
	await delay(1300);
	t.pass();
});
