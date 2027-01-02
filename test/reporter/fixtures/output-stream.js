import {setTimeout as delay} from 'node:timers/promises';

import test, {createOutputStream} from '../../../entrypoints/main.js';

const output = createOutputStream('shared logger');
const instant = createOutputStream('instant');
output.cork();
output.write('outside a test\n');

test.before(t => {
	t.log('before log');
	output.write('before hook\n');
	instant.write('before instant\n');
});

test('first', async t => {
	instant.write('first instant\n');
	await delay(10);
	output.write('first output\n');
	setTimeout(() => output.write('first late output\n'), 30);
	t.pass();
});

test('second', async t => {
	instant.write('second instant\n');
	await delay(5);
	output.write('second output\n');
	t.pass();
});

test.after.always(async () => {
	output.uncork();
	await delay(70);
	output.end('after hook\n');
});
