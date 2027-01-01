import fs from 'node:fs';
import nodePath from 'node:path';
import process from 'node:process';
import {format} from 'node:util';
import v8 from 'node:v8';

import {nodeFileTrace} from '@vercel/nft';
import createDebug from 'debug';

import {
	applyTestFileFilter,
	classify,
	buildIgnoreMatcher,
	findTests,
} from './globs.js';

const watcherDebug = createDebug('ava:watcher');

// In order to get reliable code coverage for the tests of the watcher, we need
// to make Node.js write out interim reports in various places.
const takeCoverageForSelfTests = process.env.TEST_AVA ? v8.takeCoverage : undefined;

export function available(projectDir) {
	try {
		fs.watch(projectDir, {persistent: false, recursive: true, signal: AbortSignal.abort()}); // eslint-disable-line n/prefer-promises/fs
	} catch (error) {
		if (error.code === 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM') {
			return false;
		}

		throw error;
	}

	return true;
}

export async function start({api, globs, projectDir, providers, reporter, signal, navigation, initialRun, initialPlan, ignoredPaths = []}) {
	const controller = new AbortController();
	const abortSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
	const interactive = {controller, stopStates: []};
	try {
		for await (const {files, testFileSelector, filter: runFilter, runtimeOptions, ...rest} of plan({
			api,
			globs,
			projectDir,
			providers,
			abortSignal,
			reporter,
			interactive,
			navigation,
			initialRun,
			initialPlan,
			ignoredPaths,
		})) {
			const running = api.run({
				files, filter: runFilter, testFileSelector, runtimeOptions: {...rest, ...runtimeOptions},
			});
			navigation.currentRun = running;

			await running;
			reporter.endRun();
		}
	} finally {
		interactive.stopObserving?.();
		for (const stop of interactive.stopStates) {
			stop();
		}

		clearTimeout(interactive.debounce);
		if (navigation.onQuitWatch === interactive.onQuitWatch) {
			navigation.onQuitWatch = undefined;
			navigation.onRequest = undefined;
		}

		controller.abort();
	}
}

async function * plan({
	api,
	globs,
	projectDir,
	providers,
	abortSignal,
	reporter,
	interactive,
	navigation,
	initialRun,
	initialPlan,
	ignoredPaths,
}) {
	const debug = (...args) => {
		watcherDebug(...args);
		const paths = args.slice(1).flatMap(value => {
			if (typeof value === 'string') {
				return [value];
			}

			return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
		});
		navigation.screen.monitor(format(...args), paths);
	};

	const fileTracer = new FileTracer({base: projectDir});
	const isIgnored = buildIgnoreMatcher(globs);
	const ignoredOutputPaths = new Set(ignoredPaths);

	const statsCache = new Map();
	const fileStats = path => {
		if (statsCache.has(path)) {
			return statsCache.get(path); // N.B. `undefined` is a valid value!
		}

		const stats = fs.statSync(nodePath.join(projectDir, path), {throwIfNoEntry: false});
		statsCache.set(path, stats);
		return stats;
	};

	const doesFileExist = path => fileStats(path) !== undefined;
	const cwdAndGlobs = {cwd: projectDir, ...globs};
	const changeFromPath = path => {
		const {isTest} = classify(path, cwdAndGlobs);
		const stats = fileStats(path);
		return {
			path, isTest, exists: stats !== undefined, isFile: stats?.isFile() ?? false,
		};
	};

	// Begin a file trace in the background.
	fileTracer.update(findTests(cwdAndGlobs).then(testFiles => testFiles.map(path => ({
		path: nodePath.relative(projectDir, path),
		isTest: true,
		exists: true,
	}))));

	// State tracked for test runs.
	const touchedFiles = new Set();
	const temporaryFiles = new Set();
	const failureCounts = new Map();

	const countPreviousFailures = () => {
		let previousFailures = 0;
		for (const count of failureCounts.values()) {
			previousFailures += count;
		}

		return previousFailures;
	};

	// Observe all test runs.
	const observed = new WeakSet();
	const observeRun = ({status}) => {
		if (observed.has(status)) {
			return;
		}

		observed.add(status);
		interactive.stopStates.push(status.on('stateChange', ({data: evt}) => {
			switch (evt.type) {
				case 'accessed-snapshots': {
					fileTracer.addDependency(nodePath.relative(projectDir, evt.testFile), nodePath.relative(projectDir, evt.filename));
					break;
				}

				case 'touched-files': {
					for (const file of evt.files.changedFiles) {
						touchedFiles.add(nodePath.relative(projectDir, file));
					}

					for (const file of evt.files.temporaryFiles) {
						temporaryFiles.add(nodePath.relative(projectDir, file));
					}

					break;
				}

				case 'hook-failed':
				case 'internal-error':
				case 'process-exit':
				case 'test-failed':
				case 'uncaught-exception':
				case 'unhandled-rejection':
				case 'worker-failed': {
					if (evt.testFile) {
						const path = nodePath.relative(projectDir, evt.testFile);
						failureCounts.set(path, 1 + (failureCounts.get(path) ?? 0));
					}

					break;
				}

				default: {
					break;
				}
			}
		}));
	};

	interactive.stopObserving = api.on('run', ({data}) => observeRun(data));
	if (initialPlan) {
		observeRun(initialPlan);
	}

	// State for subsequent test runs.
	let signalChanged;
	let changed = Promise.resolve({});
	let isFirstRun = true;

	const reset = () => {
		const deferred = Promise.withResolvers();
		changed = deferred.promise;
		signalChanged = deferred.resolve;
		isFirstRun = false;
	};

	navigation.setWatching(true);
	navigation.open();
	interactive.onQuitWatch = () => interactive.controller.abort();
	navigation.onQuitWatch = interactive.onQuitWatch;
	navigation.onRequest = () => signalChanged?.();

	// Whether to respond to file system changes. Used to control when the next run is prepared.
	let shouldRespondToChanges = !initialRun;

	// Tracks file paths we know have changed since the previous test run.
	const dirtyPaths = new Set();
	const filterChangedTestFiles = testFiles => navigation.filter.length === 0
		? testFiles
		: applyTestFileFilter({
			cwd: projectDir,
			filter: navigation.filter.map(({pattern}) => pattern),
			providers,
			testFiles,
			treatFilterPatternsAsFiles: false,
		});
	const debounce = setTimeout(() => {
		// The callback is invoked for a variety of reasons, not necessarily because
		// there are dirty paths. But if there are none, then there's nothing to do.
		if (dirtyPaths.size === 0) {
			takeCoverageForSelfTests?.();
			return;
		}

		// Equally, if tests are currently running, or the user is being prompted, then keep accumulating changes.
		// The timer is refreshed when we're ready to resume.
		if (!shouldRespondToChanges) {
			takeCoverageForSelfTests?.();
			return;
		}

		// If the file tracer is still analyzing dependencies, wait for that to
		// complete.
		if (fileTracer.busy !== null) {
			fileTracer.busy.then(() => debounce.refresh());
			takeCoverageForSelfTests?.();
			return;
		}

		// Identify the changes.
		const changes = [...dirtyPaths].filter(path => {
			if (ignoredOutputPaths.has(nodePath.resolve(projectDir, path))) {
				return false;
			}

			if (temporaryFiles.has(path)) {
				debug('Ignoring known temporary file %s', path);
				return false;
			}

			if (touchedFiles.has(path)) {
				debug('Ignoring known touched file %s', path);
				return false;
			}

			for (const {main} of providers) {
				switch (main.interpretChange(nodePath.join(projectDir, path))) {
					case main.changeInterpretations.ignoreCompiled: {
						debug('Ignoring compilation output %s', path);
						return false;
					}

					case main.changeInterpretations.waitForOutOfBandCompilation: {
						if (!doesFileExist(path)) {
							debug('Not waiting for out-of-band compilation of deleted %s', path);
							return true;
						}

						debug('Waiting for out-of-band compilation of %s', path);
						return false;
					}

					default:
				}
			}

			if (isIgnored(path)) {
				debug('%s is ignored by patterns', path);
				return false;
			}

			return true;
		}).flatMap(path => {
			const change = changeFromPath(path);

			for (const {main} of providers) {
				const sources = main.resolvePossibleOutOfBandCompilationSources(nodePath.join(projectDir, path));
				if (sources === null) {
					continue;
				}

				if (sources.length === 1) {
					const [source] = sources;
					const newPath = nodePath.relative(projectDir, source);
					if (change.exists) {
						debug('Interpreting %s as %s', path, newPath);
						return changeFromPath(newPath);
					}

					debug('Interpreting deleted %s as deletion of %s', path, newPath);
					return {...changeFromPath(newPath), exists: false};
				}

				const relativeSources = sources.map(source => nodePath.relative(projectDir, source));
				debug('Change of %s could be due to deletion of multiple source files %j', path, relativeSources);
				return relativeSources.filter(possiblePath => fileTracer.has(possiblePath)).map(newPath => {
					debug('Interpreting %s as deletion of %s', path, newPath);
					return changeFromPath(newPath);
				});
			}

			return change;
		}).filter(change => {
			// Filter out changes to directories. However, if a directory was deleted,
			// we cannot tell that it used to be a directory.
			if (change.exists && !change.isFile) {
				debug('%s is not a file', change.path);
				return false;
			}

			return true;
		});

		// Stats only need to be cached while we identify changes.
		statsCache.clear();

		// Identify test files that need to be run next, and whether there are
		// non-ignored file changes that mean we should run all test files.
		const uniqueTestFiles = new Set();
		const deletedTestFiles = new Set();
		const nonTestFiles = [];
		for (const {path, isTest, exists} of changes) {
			if (!exists) {
				debug('%s was deleted', path);
			}

			if (isTest) {
				debug('%s is a test file', path);
				if (exists) {
					uniqueTestFiles.add(path);
				} else {
					failureCounts.delete(path); // Stop tracking failures for deleted tests.
					reporter.results.forgetFile(nodePath.join(projectDir, path));
					deletedTestFiles.add(path);
				}
			} else {
				debug('%s is not a test file', path);

				const dependingTestFiles = fileTracer.traceToTestFile(path);
				if (dependingTestFiles.length > 0) {
					debug('%s is depended on by test files %o', path, dependingTestFiles);
					for (const testFile of dependingTestFiles) {
						uniqueTestFiles.add(testFile);
					}
				} else {
					debug('%s is not known to be depended on by test files', path);
					nonTestFiles.push(path);
				}
			}
		}

		// One more pass to make sure deleted test files are not run. This is needed
		// because test files are selected when files they depend on are changed.
		for (const path of deletedTestFiles) {
			uniqueTestFiles.delete(path);
		}

		// Clear state from the previous run and detected file changes.
		dirtyPaths.clear();
		temporaryFiles.clear();
		touchedFiles.clear();

		// In the background, update the file tracer to reflect the changes.
		if (changes.length > 0) {
			fileTracer.update(changes);
		}

		if (nonTestFiles.length > 0) {
			debug('Non-test files changed, running all tests');
			failureCounts.clear(); // All tests are run, so clear previous failures.
			signalChanged();
		} else if (uniqueTestFiles.size > 0) {
			const testFiles = filterChangedTestFiles([...uniqueTestFiles].map(file => nodePath.join(projectDir, file)));
			if (testFiles.length > 0) {
				signalChanged({testFiles: testFiles.map(file => nodePath.relative(projectDir, file))});
			}
		}

		takeCoverageForSelfTests?.();
	}, 100).unref();
	interactive.debounce = debounce;

	// Detect changed files.
	(async () => {
		try {
			for await (const {filename} of fs.promises.watch(projectDir, {recursive: true, signal: abortSignal})) {
				if (filename === null) {
					continue;
				}

				dirtyPaths.add(filename);
				debug('Detected change in %s', filename);
				debounce.refresh();
			}
		} catch (error) {
			if (error.name !== 'AbortError') {
				// We're not expecting any other errors. If they do occur, they'll be unhandled rejections.
				throw error;
			}
		}
	})();

	debug('Watching for changes');

	abortSignal?.addEventListener('abort', () => {
		signalChanged?.();
	});

	// And finally, the watch loop.
	if (initialRun) {
		reset();
		await initialRun;
		navigation.setRunning(false);
		shouldRespondToChanges = true;
		debounce.refresh();
	}

	while (abortSignal?.aborted !== true) {
		const {testFiles = []} = (await changed) ?? {}; // eslint-disable-line no-await-in-loop

		if (abortSignal?.aborted) {
			break;
		}

		// Values are changed by refresh() so copy them now.
		const instructFirstRun = isFirstRun;
		const action = navigation.takePending();

		reset(); // Make sure the next run can be triggered.

		const options = navigation.runOptions(action);
		if (action?.type === 'rerun-failures' && options.files.length === 0) {
			navigation.screen.setMessage('No failing files to rerun');
			navigation.screen.render();
			continue;
		}

		if (!action && testFiles.length > 0) {
			options.files = testFiles.map(file => nodePath.join(projectDir, file));
			options.testFileSelector = (_allFiles, selectedFiles) => filterChangedTestFiles(selectedFiles);
		}

		navigation.setRunning(true);
		shouldRespondToChanges = false;
		yield {...options, firstRun: instructFirstRun, countPreviousFailures};
		navigation.setRunning(false);
		shouldRespondToChanges = !navigation.debugging;
		debounce.refresh();
	}
}

// State management for file tracer.
class Node {
	#children = new Map();
	#parents = new Map();
	isTest = false;

	constructor(path) {
		this.path = path;
	}

	#addParent(node) {
		this.#parents.set(node.path, node);
	}

	#removeChild(node) {
		this.#children.delete(node.path);
	}

	#removeParent(node) {
		this.#parents.delete(node.path);
	}

	get parents() {
		return this.#parents.keys();
	}

	addChild(node) {
		this.#children.set(node.path, node);
		node.#addParent(this);
	}

	prune() {
		for (const child of this.#children.values()) {
			child.#removeParent(this);
		}

		for (const parent of this.#parents.values()) {
			parent.#removeChild(this);
		}
	}
}

class Tree extends Map {
	get(path) {
		if (!this.has(path)) {
			this.set(path, new Node(path));
		}

		return super.get(path);
	}

	delete(path) {
		const node = this.get(path);
		node?.prune();
		super.delete(path);
	}
}

// Track file dependencies to determine which test files to run.
class FileTracer {
	#base;
	#cache = Object.create(null);
	#pendingTrace = null;
	#tree = new Tree();

	constructor({base}) {
		this.#base = base;
	}

	async #update(changes) {
		await this.#pendingTrace; // Guard against race conditions.

		let shouldReuseCache = true;
		const knownTestFiles = new Set();
		const deletedFiles = new Set();
		const filesToTrace = new Set();
		for (const {path, isTest, exists} of await changes) {
			if (exists) {
				if (isTest) {
					knownTestFiles.add(path);
				}

				filesToTrace.add(path);
			} else {
				deletedFiles.add(path);
			}

			// The cache can be reused as long as the changes are just for new files.
			shouldReuseCache &&= !this.#tree.has(path);
		}

		// Remove deleted files from the tree.
		for (const path of deletedFiles) {
			this.#tree.delete(path);
		}

		// Create a new cache if the old one can't be reused.
		if (!shouldReuseCache) {
			this.#cache = Object.create(null);
		}

		// If all changes are deletions then there is no more work to do.
		if (filesToTrace.size === 0) {
			return;
		}

		// Always retrace all test files, in case a file was deleted and then replaced.
		for (const node of this.#tree.values()) {
			if (node.isTest) {
				filesToTrace.add(node.path);
			}
		}

		// Trace any new and changed files.
		const {fileList, reasons} = await nodeFileTrace([...filesToTrace], {
			analysis: { // Only trace exact imports.
				emitGlobs: false,
				computeFileReferences: false,
				evaluatePureExpressions: true,
			},
			base: this.#base,
			cache: this.#cache,
			conditions: ['node'],
			exportsOnly: true, // Disregard "main" in package files when "exports" is present.
			ignore: ['**/node_modules/**'], // Don't trace through installed dependencies.
		});

		// Update the tree.
		for (const path of fileList) {
			const node = this.#tree.get(path);
			node.isTest = knownTestFiles.has(path);

			const {parents} = reasons.get(path);
			for (const parent of parents) {
				const parentNode = this.#tree.get(parent);
				parentNode.addChild(node);
			}
		}
	}

	get busy() {
		return this.#pendingTrace;
	}

	traceToTestFile(startingPath) {
		const todo = [startingPath];
		const testFiles = new Set();
		const visited = new Set();
		for (let index = 0; index < todo.length; index++) {
			const dependencyPath = todo[index];
			if (visited.has(dependencyPath)) {
				continue;
			}

			visited.add(dependencyPath);

			const node = this.#tree.get(dependencyPath);
			if (node === undefined) {
				continue;
			}

			if (node.isTest) {
				testFiles.add(node.path);
			} else {
				todo.push(...node.parents);
			}
		}

		return [...testFiles];
	}

	addDependency(testFile, path) {
		const testNode = this.#tree.get(testFile);
		testNode.isTest = true;

		const node = this.#tree.get(path);
		testNode.addChild(node);
	}

	has(path) {
		return this.#tree.has(path);
	}

	update(changes) {
		const current = this.#update(changes).finally(() => {
			if (this.#pendingTrace === current) {
				this.#pendingTrace = null;
			}
		});

		this.#pendingTrace = current;
	}
}
