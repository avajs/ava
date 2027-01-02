import test from '../../entrypoints/main.js';
import {generateSeed, shuffleWithSeed} from '../../lib/randomize.js';

const files = ['a.js', 'b.js', 'c.js', 'd.js', 'e.js', 'f.js', 'g.js', 'h.js'];

test('same seed produces same order', t => {
	t.deepEqual(shuffleWithSeed(files, 42), shuffleWithSeed(files, 42));
});

test('different seeds produce different orders', t => {
	t.notDeepEqual(shuffleWithSeed(files, 1), shuffleWithSeed(files, 2));
});

test('shuffle contains every file exactly once and does not mutate input', t => {
	const shuffled = shuffleWithSeed(files, 1234);
	t.deepEqual([...shuffled].sort(), [...files].sort());
	t.deepEqual(files, ['a.js', 'b.js', 'c.js', 'd.js', 'e.js', 'f.js', 'g.js', 'h.js']);
});

test('generateSeed returns a non-negative integer', t => {
	const seed = generateSeed();
	t.true(Number.isInteger(seed));
	t.true(seed >= 0);
});
