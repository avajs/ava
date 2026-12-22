import fs from 'node:fs';
import path from 'node:path';

import test from '@ava/test';

import {createRandom, shuffle} from '../../lib/randomization.js';
import {fixture, resolveFixtureDirectory} from '../helpers/exec.js';

const declaredOrder = [
	'serial one',
	'serial two',
	'one',
	'two',
	'three',
	'four',
	'five',
	'six',
	'seven',
	'eight',
	'nine',
	'ten',
];

const readOrder = () => fs.readFileSync(path.join(resolveFixtureDirectory(), 'order.txt'), 'utf8').trim().split('\n');

test('createRandom is deterministic for a given seed', t => {
	const first = createRandom('seed');
	const second = createRandom('seed');
	t.deepEqual(
		[first(), first(), first()],
		[second(), second(), second()],
	);
});

test('shuffle produces a permutation, reproducibly', t => {
	const input = [1, 2, 3, 4, 5, 6, 7, 8];
	const shuffled = shuffle([...input], createRandom('seed'));
	t.deepEqual(shuffled.toSorted((a, b) => a - b), input);
	t.deepEqual(shuffle([...input], createRandom('seed')), shuffled);
});

test.serial('tests run in declared order by default', async t => {
	await fixture(['order.js']);
	t.deepEqual(readOrder(), declaredOrder);
});

test.serial('a seed randomizes the order of concurrent tests, reproducibly', async t => {
	await fixture(['--seed=42', 'order.js']);
	const firstRun = readOrder();
	t.deepEqual(firstRun.slice(0, 2), ['serial one', 'serial two'], 'serial tests keep their declared order');
	t.deepEqual(firstRun.slice(2).toSorted((a, b) => a.localeCompare(b)), declaredOrder.slice(2).toSorted((a, b) => a.localeCompare(b)), 'all concurrent tests ran');
	t.notDeepEqual(firstRun, declaredOrder, 'concurrent tests were randomized');

	await fixture(['--seed=42', 'order.js']);
	t.deepEqual(readOrder(), firstRun, 'the same seed reproduces the same order');
});

test.serial('--randomize generates and reports a seed', async t => {
	const {stdout} = await fixture(['--randomize', 'order.js']);
	t.regex(stdout, /Randomized test order with seed: \S+/);
});
