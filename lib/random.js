/* eslint-disable no-bitwise -- Bitwise operations are inherent to the hash and PRNG implementations below. */
import {randomInt} from 'node:crypto';

// Seeded randomization helpers for `--randomize` / `--seed`.
//
// The seed is an opaque string. All ordering decisions are derived from it
// using a small, deterministic PRNG (splitmix32 seeded with an FNV-1a hash of
// the seed string), so a given seed always reproduces the same order for the
// same selection of test files and tests.

function hashSeed(seed) {
	// FNV-1a, 32-bit.
	let hash = 0x81_1C_9D_C5;
	for (let index = 0; index < seed.length; index++) {
		hash ^= seed.codePointAt(index);
		hash = Math.imul(hash, 0x01_00_01_93);
	}

	return hash >>> 0;
}

function createRng(seed) {
	let state = hashSeed(seed);
	return () => {
		state = (state + 0x9E_37_79_B9) >>> 0;
		let z = state;
		z = Math.imul(z ^ (z >>> 16), 0x21_F0_AA_AD);
		z = Math.imul(z ^ (z >>> 15), 0x73_5A_2D_97);
		return ((z ^ (z >>> 15)) >>> 0) / 4_294_967_296;
	};
}

// Derive a scoped seed, e.g. for the tests within a single file, so that the
// ordering of one scope does not depend on the items in another.
export function deriveSeed(seed, scope) {
	return `${seed}\n${scope}`;
}

// Return a shuffled copy of `items`, using a Fisher–Yates shuffle driven by a
// PRNG seeded with `seed`. The input array is not modified.
export function shuffleWithSeed(items, seed) {
	const rng = createRng(seed);
	const result = [...items];
	for (let index = result.length - 1; index > 0; index--) {
		const swapIndex = Math.floor(rng() * (index + 1));
		const item = result[index];
		result[index] = result[swapIndex];
		result[swapIndex] = item;
	}

	return result;
}

// Generate a new seed. Seeds are decimal strings so they can be reported to
// the user and replayed with `--seed=<value>`.
export function generateSeed() {
	return String(randomInt(0, 2 ** 31));
}
