import fs from 'node:fs';
import path from 'node:path';

import {splitPatternAndLineNumbers} from './line-numbers.js';

const TEST_DIRECTORY_NAMES = new Set(['test', 'tests', '__tests__']);

// Derive the test-file suffix ('.test' or '.spec') from the normalized file
// patterns, falling back to '.test' when neither is present. When both are
// present, '.test' wins as the canonical suffix.
export function deriveTestSuffix(filePatterns) {
	for (const pattern of filePatterns) {
		if (pattern.includes('.test.')) {
			return '.test';
		}
	}

	for (const pattern of filePatterns) {
		if (pattern.includes('.spec.')) {
			return '.spec';
		}
	}

	return '.test';
}

function isTestFile(filePath) {
	const {base, dir, name} = path.parse(filePath);

	// `test.js` and `src/test.js` are test files per the default patterns,
	// as are `test-<name>.<ext>` and `<name>.test.<ext>` / `<name>.spec.<ext>`.
	if (
		name === 'test'
		|| base.startsWith('test-')
		|| name.endsWith('.test')
		|| name.endsWith('.spec')
	) {
		return true;
	}

	// Anything under a `test/`, `tests/` or `__tests__/` directory.
	for (const segment of dir.split(path.sep)) {
		if (TEST_DIRECTORY_NAMES.has(segment)) {
			return true;
		}
	}

	return false;
}

// Map a source file to its test counterpart, e.g. `foo.js` becomes
// `foo.test.js`. Paths that already point at test files are returned
// unchanged. Line-number suffixes (e.g. `foo.js:4,7-9`) are preserved.
export function mapSourceToTest(sourcePath, suffix) {
	const {pattern, lineNumbers} = splitPatternAndLineNumbers(sourcePath);
	const {dir, ext, name} = path.parse(pattern);
	const mapped = isTestFile(pattern) ? pattern : path.join(dir, `${name}${suffix}${ext}`);
	return lineNumbers === null ? mapped : `${mapped}:${lineNumbers.join(',')}`;
}

// Candidate locations for the test counterpart of a source file, most
// specific first: colocated with the source, in a `test/` directory next to
// it, in a mirrored `test/` tree (`src/` becomes `test/`), in a top-level
// `test/` directory, and finally next to the source at the project root.
// Line-number suffixes (e.g. `foo.js:4,7-9`) are preserved on every
// candidate.
export function candidateTestPaths(sourcePath, suffix) {
	const {pattern, lineNumbers} = splitPatternAndLineNumbers(sourcePath);
	const {dir, ext, name} = path.parse(pattern);
	const testFileName = `${name}${suffix}${ext}`;
	const lineSuffix = lineNumbers === null ? '' : `:${lineNumbers.join(',')}`;
	const candidates = [
		path.join(dir, testFileName),
		...['test', 'tests', '__tests__'].map(testDir => path.join(dir, testDir, testFileName)),
	];

	// Mirror `src/` (or `source/`) trees into `test/` trees, e.g.
	// `src/deep/foo.js` becomes `test/deep/foo.test.js`.
	const segments = dir.split(path.sep);
	if (segments[0] === 'src' || segments[0] === 'source') {
		const rest = segments.slice(1);
		for (const testDir of ['test', 'tests', '__tests__']) {
			candidates.push(path.join(testDir, ...rest, testFileName));
		}
	}

	for (const testDir of ['test', 'tests', '__tests__']) {
		candidates.push(path.join(testDir, testFileName));
	}

	candidates.push(testFileName);
	return [...new Set(candidates)].map(candidate => candidate + lineSuffix);
}

function findExistingCandidate(candidates, cwd) {
	for (const candidate of candidates) {
		const {pattern: candidatePattern} = splitPatternAndLineNumbers(candidate);
		let candidateStats;
		try {
			candidateStats = fs.statSync(path.resolve(cwd, candidatePattern));
		} catch {
			candidateStats = undefined;
		}

		if (candidateStats?.isFile()) {
			return candidate;
		}
	}

	return undefined;
}

// Resolve prioritized source files to the test files that should run.
// Directories pass through unchanged (the filter expands them). Files whose
// test counterpart does not exist are reported in `missing` instead of
// failing the run; the reported path is the colocated candidate.
export function resolvePrioritizedFiles(paths, {cwd, suffix}) {
	const files = [];
	const missing = [];
	for (const sourcePath of paths) {
		const {pattern} = splitPatternAndLineNumbers(sourcePath);
		let stats;
		try {
			stats = fs.statSync(path.resolve(cwd, pattern));
		} catch {
			stats = undefined;
		}

		if (stats?.isDirectory()) {
			files.push(sourcePath);
			continue;
		}

		if (isTestFile(pattern)) {
			if (stats?.isFile()) {
				files.push(sourcePath);
			} else {
				missing.push({source: sourcePath, test: sourcePath});
			}

			continue;
		}

		const candidates = candidateTestPaths(sourcePath, suffix);
		const found = findExistingCandidate(candidates, cwd);

		if (found === undefined) {
			missing.push({source: sourcePath, test: candidates[0]});
		} else {
			files.push(found);
		}
	}

	return {files, missing};
}
