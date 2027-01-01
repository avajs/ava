import test from '@ava/test';

import {fixture} from '../helpers/exec.js';

test('runs a single completion handler', async t => {
	const result = await fixture(['one.js']);
	t.true(result.stdout.replaceAll('\r\n', '\n').includes('\none\n'));
});

test('runs multiple completion handlers in registration order', async t => {
	const result = await fixture(['two.js']);
	t.true(result.stdout.replaceAll('\r\n', '\n').includes('\none\ntwo\n'));
});

test('completion handlers may exit the process', async t => {
	await t.notThrowsAsync(fixture(['exit0.js']));
});
