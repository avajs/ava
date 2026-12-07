import test from '@ava/test';

import scheduler from '../../lib/scheduler.js';

const files = [
	'test/a.js',
	'test/b.js',
	'test/c.js',
	'test/d.js',
	'test/e.js',
	'test/f.js',
	'test/g.js',
	'test/h.js',
	'test/i.js',
	'test/j.js',
];

test('no seed leaves the order untouched', t => {
	t.deepEqual(scheduler.randomizeFileOrder(files, undefined), files);
	t.deepEqual(scheduler.randomizeFileOrder(files, null), files);
});

test('the same seed reproduces the same order', t => {
	t.deepEqual(scheduler.randomizeFileOrder(files, 42), scheduler.randomizeFileOrder(files, 42));
});

test('different seeds produce different orders', t => {
	t.notDeepEqual(scheduler.randomizeFileOrder(files, 1), scheduler.randomizeFileOrder(files, 2));
});

test('the result is a permutation of the input', t => {
	const shuffled = scheduler.randomizeFileOrder(files, 1234);

	t.is(shuffled.length, files.length);
	t.deepEqual(shuffled.toSorted((a, b) => a.localeCompare(b)), files.toSorted((a, b) => a.localeCompare(b)));
	t.notDeepEqual(shuffled, files);
});

test('a single file is never reordered', t => {
	t.deepEqual(scheduler.randomizeFileOrder(['test/a.js'], 7), ['test/a.js']);
});
