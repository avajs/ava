// Deterministic pseudo-random number generator (mulberry32).
// Given the same seed it always produces the same sequence, so a
// randomized test file order can be reproduced with `--seed`.
export function mulberry32(seed) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6D2B_79F5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}

export function generateSeed() {
	return Math.floor(Math.random() * 4_294_967_296) >>> 0;
}

// Returns a shuffled copy of `files`; the input array is not mutated.
export function shuffleWithSeed(files, seed) {
	const random = mulberry32(seed);
	const shuffled = [...files];
	for (let i = shuffled.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
	}

	return shuffled;
}
