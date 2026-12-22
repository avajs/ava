import {createHash, randomInt} from 'node:crypto';

// Create a deterministic pseudo-random number generator from a seed string. Digests of
// the seed are used as the source of random numbers, so the same seed always produces
// the same sequence of numbers.
export const createRandom = seed => {
	let counter = 0;
	const values = [];
	return () => {
		if (values.length === 0) {
			const digest = createHash('sha256').update(`${seed}:${counter++}`).digest();
			for (let offset = 0; offset + 4 <= digest.length; offset += 4) {
				values.push(digest.readUInt32BE(offset) / (2 ** 32));
			}
		}

		return values.shift();
	};
};

// Shuffle an array in place, using the Fisher–Yates algorithm.
export const shuffle = (array, random) => {
	for (let index = array.length - 1; index > 0; index--) {
		const other = Math.floor(random() * (index + 1));
		const value = array[index];
		array[index] = array[other];
		array[other] = value;
	}

	return array;
};

// Generate a random seed, used when test order randomization is enabled without a
// specific seed. The seed is reported so the order can be reproduced later.
export const generateSeed = () => randomInt(0, (2 ** 48) - 1).toString(36);
