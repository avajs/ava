/* eslint-disable no-bitwise -- the PRNG below is defined in terms of 32-bit integer operations */
import fs from 'node:fs';
import path from 'node:path';

import writeFileAtomic from 'write-file-atomic';

import isCi from './is-ci.js';

const FILENAME = 'failing-tests.json';

// Deterministic pseudo-random number generator. Any seed value produces a
// fixed sequence, which is what makes a randomized run reproducible.
function mulberry32(seed) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6D_2B_79_F5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}

function shuffleFiles(files, seed) {
	const shuffled = [...files];
	const random = mulberry32(seed);
	for (let index = shuffled.length - 1; index > 0; index--) {
		const swapIndex = Math.floor(random() * (index + 1));
		const current = shuffled[index];
		shuffled[index] = shuffled[swapIndex];
		shuffled[swapIndex] = current;
	}

	return shuffled;
}

const scheduler = {
	storeFailedTestFiles(runStatus, cacheDir) {
		if (isCi || !cacheDir) {
			return;
		}

		const filename = path.join(cacheDir, FILENAME);
		// Given that we're writing to a cache directory, consider this file
		// temporary.
		const temporaryFiles = [filename];
		try {
			writeFileAtomic.sync(filename, JSON.stringify(runStatus.getFailedTestFiles()), {
				tmpfileCreated(tmpfile) {
					temporaryFiles.push(tmpfile);
				},
			});
		} catch {}

		return {
			changedFiles: [],
			temporaryFiles,
		};
	},

	// Order test-files, so that files with failing tests come first
	failingTestsFirst(selectedFiles, cacheDir, cacheEnabled) {
		if (isCi || cacheEnabled === false) {
			return selectedFiles;
		}

		const filePath = path.join(cacheDir, FILENAME);
		let failedTestFiles;
		try {
			failedTestFiles = JSON.parse(fs.readFileSync(filePath, 'utf8'));
		} catch {
			return selectedFiles;
		}

		return selectedFiles.toSorted((f, s) => {
			if (failedTestFiles.includes(f) && failedTestFiles.includes(s)) {
				return 0;
			}

			if (failedTestFiles.includes(f)) {
				return -1;
			}

			return failedTestFiles.includes(s) ? 1 : 0;
		});
	},

	// Randomize the order test-files are started in. Passing the same seed with
	// the same selection reproduces the same order, which is how a failure found
	// in a random run can be debugged. No seed means no reordering.
	randomizeFileOrder(selectedFiles, seed) {
		return seed === undefined || seed === null || selectedFiles.length < 2
			? selectedFiles
			: shuffleFiles(selectedFiles, seed);
	},
};

export default scheduler;
