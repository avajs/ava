import {test} from 'tap';

import {deriveSeed, generateSeed, shuffleWithSeed} from '../lib/random.js';

test('shuffleWithSeed returns a shuffled copy, leaving the input intact', t => {
	const input = [1, 2, 3, 4, 5, 6, 7, 8];
	const shuffled = shuffleWithSeed(input, '42');
	t.same(shuffled.toSorted((a, b) => a - b), input, 'result is a permutation of the input');
	t.same(input, [1, 2, 3, 4, 5, 6, 7, 8], 'input is not modified');
	t.notSame(shuffled, input, 'a new array is returned');
	t.end();
});

test('shuffleWithSeed is deterministic for the same seed', t => {
	const input = [1, 2, 3, 4, 5, 6, 7, 8];
	t.same(shuffleWithSeed(input, '42'), shuffleWithSeed(input, '42'));
	t.same(shuffleWithSeed(input, '42'), [3, 4, 6, 7, 5, 8, 1, 2]);
	t.end();
});

test('shuffleWithSeed produces different orders for different seeds', t => {
	const input = [1, 2, 3, 4, 5, 6, 7, 8];
	t.notSame(shuffleWithSeed(input, '42'), shuffleWithSeed(input, '7'));
	t.end();
});

test('deriveSeed scopes the seed', t => {
	const input = [1, 2, 3, 4, 5, 6, 7, 8];
	const a = shuffleWithSeed(input, deriveSeed('42', 'a.js'));
	const b = shuffleWithSeed(input, deriveSeed('42', 'b.js'));
	t.notSame(a, b, 'different scopes shuffle differently');
	t.same(a, shuffleWithSeed(input, deriveSeed('42', 'a.js')), 'same scope reproduces the order');
	t.end();
});

test('shuffleWithSeed handles empty and single-item arrays', t => {
	t.same(shuffleWithSeed([], '42'), []);
	t.same(shuffleWithSeed(['only'], '42'), ['only']);
	t.end();
});

test('generateSeed returns a non-empty numeric string', t => {
	const seed = generateSeed();
	t.type(seed, 'string');
	t.match(seed, /^\d+$/);
	t.end();
});
