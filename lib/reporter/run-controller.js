import {Buffer} from 'node:buffer';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline';
import {stripVTControlCharacters} from 'node:util';

import arrgv from 'arrgv';
import * as matcher from 'matcher';

import {applyTestFileFilter, normalizePattern} from '../globs.js';
import {splitPatternAndLineNumbers} from '../line-numbers.js';

import colors from './colors.js';
import {safePath, stackFrame} from './file-link.js';
import Interactive, {failingFiles, messageWhileRunning, selectionActions} from './interactive.js';
import {diagnosticTypes} from './result-model.js';

const quote = value => `'${String(value).replaceAll('\'', String.raw`'\''`)}'`;
const shellArgument = value => !value.startsWith('=') && /^[\w%+,\-./:=@]+$/u.test(value) ? value : quote(value);
const formatFilter = value => value && !/[\s"'\\]/u.test(value) ? value : quote(value);
const filePattern = ({pattern, lineNumbers}) => `${pattern}${lineNumbers?.length ? `:${lineNumbers.join(',')}` : ''}`;
const clipboardText = text => stripVTControlCharacters(text)
	.replaceAll(/\p{Control}/gu, character => character === '\n' || character === '\t' ? character : '');
const markdownText = text => clipboardText(text).replaceAll(/\s/gu, ' ').replaceAll(/[#&*<>[\\\]_`~]/gu, String.raw`\$&`);
const backticks = (text, minimum) => {
	let length = minimum;
	for (const run of text.matchAll(/`+/gu)) {
		length = Math.max(length, run[0].length + 1);
	}

	return '`'.repeat(length);
};

const inlineCode = text => {
	const clean = clipboardText(text).replaceAll(/\s/gu, ' ');
	const fence = backticks(clean, 1);
	const padding = clean.startsWith('`') || clean.endsWith('`') ? ' ' : '';

	return `${fence}${padding}${clean}${padding}${fence}`;
};

const codeBlock = (text, language) => {
	const clean = clipboardText(text);
	const fence = backticks(clean, 3);

	return `${fence}${language}\n${clean}\n${fence}`;
};

const relativeStack = (text, stack, projectDir) => clipboardText(text).split('\n').map(line => {
	const frame = stackFrame(line, stack);
	return frame
		? line.replace(frame.label, () => `${safePath(path.relative(projectDir, frame.file))}:${frame.line}:${frame.column}`)
		: line;
}).join('\n');

const packageManagerCommands = new Map([
	['npm', 'npx ava'],
	['pnpm', 'pnpm exec ava'],
	['yarn', 'yarn exec ava'],
]);
const resumeExcludedOptions = new Set(['--watch', '--no-watch', '-w']);
const copyExcludedOptions = resumeExcludedOptions.union(new Set(['--interactive', '--no-interactive', '-i']));
const filterOverrideActions = new Set(['run-all', 'rerun-failures', ...selectionActions]);

function resumeCommand(projectDir) {
	let manifest;
	try {
		const contents = fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8');
		manifest = JSON.parse(contents.replace(/^\u{FEFF}/u, ''));
	} catch {
		return 'npx ava';
	}

	const packageManager = manifest?.devEngines?.packageManager;
	if (packageManager === undefined) {
		return 'npx ava';
	}

	const entries = Array.isArray(packageManager) ? packageManager : [packageManager];
	const names = new Set(entries.map(entry => entry?.name));
	return names.size === 1 ? packageManagerCommands.get(entries[0]?.name) ?? 'npx ava' : 'npx ava';
}

export default class RunController {
	#wasRaw;
	#wasFlowing;
	#wake;
	#stopNotices;
	#api;
	#reporter;
	#projectDir;
	#stdin;
	#stdout;
	#invocationOptions;
	#workerArgv;
	#cwd;
	#filter;
	#match;
	#pending;
	#running = false;
	#watching = false;
	#closed = false;
	#interrupted = false;
	#debugging = false;
	#onKey = (text, key) => {
		if (text === 'i' && this.#running && !this.screen.isOpen) {
			this.open();
		} else if (!this.screen.isOpen && key.ctrl && key.name === 'c') {
			this.dispatch({type: 'interrupt'});
		}
	};
	#onSignal = () => this.dispatch({type: 'interrupt'});
	#onExit = () => this.close();
	#onDisconnect = () => this.#api.disconnectDebug();
	onWatch;
	onQuitWatch;
	onRequest;
	currentRun;

	constructor({api, reporter, filter, match, projectDir, cwd = projectDir, stdin = process.stdin, stdout = reporter.reportStream, invocationOptions = [], workerArgv = []}) {
		this.#api = api;
		this.#reporter = reporter;
		this.#projectDir = projectDir;
		this.#cwd = cwd;
		this.#stdin = stdin;
		this.#stdout = stdout;
		this.#invocationOptions = invocationOptions;
		this.#workerArgv = workerArgv;
		this.#filter = filter;
		this.#match = match;
		this.screen = new Interactive({
			reporter, stdin, stdout, watching: false, onAction: action => this.dispatch(action),
			matchesFilter: (file, entry) => this.matches(file, entry),
		});
		this.updateFilters();
	}

	#copyResults(action) { // eslint-disable-line complexity
		if (!this.#stdout.isTTY) {
			this.screen.setMessage('Copying results requires a terminal with clipboard support');
			return;
		}

		const blocks = [];
		const files = new Set();
		const copiedEntries = [];
		for (const [file, result] of this.#reporter.results.files) {
			if (action.type === 'copy-selection' && file !== action.file) {
				continue;
			}

			const entries = result.entries.filter(entry => action.type === 'copy-failures'
				? entry.type === 'test-failed' || entry.type === 'hook-failed' || diagnosticTypes.has(entry.type)
				: !action.entry || action.entry === entry);
			if (entries.length === 0) {
				continue;
			}

			files.add(file);
			copiedEntries.push(...entries);
			blocks.push(`## ${inlineCode(this.#reporter.relativeFile(file))}`);
			for (const entry of entries) {
				const stale = result.stale || entry.stale ? ' [stale]' : '';
				const testHeading = `### ${markdownText(entry.title ?? entry.type)}${stale}`;
				const known = entry.knownFailing ? (entry.type === 'test-failed' ? ' (unexpected pass)' : ' (known failing)') : '';
				const status = `${entry.type.replaceAll('-', ' ')}${known}${entry.failurePhase ? ` (${entry.failurePhase})` : ''}`;
				blocks.push(`${testHeading}\n\n**Result:** ${markdownText(status)}`);
				for (const {heading, assertion, description, text, stack, language = 'text'} of this.#reporter.formatResultComponents(entry)) {
					const title = `${markdownText(heading)}${assertion ? `: ${inlineCode(assertion)}` : ''}`;
					blocks.push([
						`#### ${title}`,
						...description ? [markdownText(description)] : [],
						...text ? [codeBlock(stack ? relativeStack(text, stack, this.#projectDir) : text, language)] : [],
					].join('\n\n'));
				}
			}
		}

		if (blocks.length === 0) {
			this.screen.setMessage(action.type === 'copy-failures' ? 'No failures to copy' : 'Select a test or file with results to copy');
			return;
		}

		const filter = [...files].map(file => ({pattern: path.relative(this.#projectDir, file)}));
		const invocation = this.invocation({
			filter, match: [], watching: false, interactive: false,
		});
		const base = `Base path: ${inlineCode(this.#projectDir)}. Relative file paths below are relative to this directory.`;
		const runDirectory = this.#cwd === this.#projectDir ? 'the base directory' : inlineCode(this.#cwd);
		const isFailureCopy = action.type === 'copy-failures';
		const isPassedTestCopy = copiedEntries.length === 1 && copiedEntries[0].type === 'test-passed';
		const isFailedTestCopy = copiedEntries.length === 1 && copiedEntries[0].type === 'test-failed';
		const areOnlyPassedTests = copiedEntries.length > 0 && copiedEntries.every(entry => entry.type === 'test-passed');
		let heading = 'AVA test results';
		if (isFailureCopy) {
			heading = 'AVA failed tests';
		} else if (isFailedTestCopy) {
			heading = 'AVA failed test';
		} else if (isPassedTestCopy) {
			heading = 'AVA passed test';
		} else if (areOnlyPassedTests) {
			heading = 'AVA passed tests';
		}

		const text = `# ${heading}\n\n${base}\n\nRun this command from ${runDirectory} to rerun the test files below:\n\n${codeBlock(invocation, 'sh')}\n\n${blocks.join('\n\n')}\n`;
		const encoded = Buffer.from(text).toString('base64');
		this.#stdout.write(`\u{1B}]52;c;${encoded}\u{7}`);
		this.screen.setMessage(action.type === 'copy-selection'
			? `Clipboard copy requested. Use ${colors.key('Y')} to copy all failures at once.`
			: 'Clipboard copy requested (terminal support required)');
	}

	#request(action) {
		if (this.#pending?.type !== 'run-all' || action.type === 'run-all') {
			this.#pending = action;
		}

		this.onRequest?.();
		this.#wake?.();
		this.#wake = undefined;
	}

	start() {
		this.#wasRaw = this.#stdin.isRaw;
		this.#wasFlowing = this.#stdin.readableFlowing;
		readline.emitKeypressEvents(this.#stdin);
		this.#stdin.setRawMode(true);
		this.#stdin.resume();
		this.#stdin.on('keypress', this.#onKey);
		process.on('SIGINT', this.#onSignal);
		process.once('exit', this.#onExit);
		this.#reporter.setCanInteract(true);
		this.#stopNotices = this.#reporter.notices?.subscribe(() => this.screen.noticesChanged());
	}

	close() {
		try {
			this.screen.close();
		} finally {
			this.#stdin.off('keypress', this.#onKey);
			process.off('SIGINT', this.#onSignal);
			process.off('exit', this.#onExit);
			this.#stopNotices?.();
			this.#stdin.setRawMode(this.#wasRaw === true);
			if (!this.#wasFlowing) {
				this.#stdin.pause();
			}

			this.#reporter.setCanInteract(false);
		}
	}

	open() {
		this.screen.setWatching(this.#watching);
		this.screen.setRunning(this.#running);
		if (!this.screen.isOpen) {
			this.screen.open();
		}
	}

	setRunning(running) {
		this.#running = running;
		this.screen.setRunning(running);
		this.screen.setMessage('');
		this.updateFilters();
		if (!running) {
			this.screen.reveal(true);
		}

		this.screen.render();
	}

	setWatching(watching) {
		this.#watching = watching;
		this.screen.setWatching(watching);
		this.#reporter.watching = watching;
	}

	takePending() {
		const action = this.#pending;
		this.#pending = undefined;
		return action;
	}

	observe(event) {
		switch (event.type) {
			case 'debug-listening': {
				this.#debugging = true;
				break;
			}

			case 'debug-disconnected': {
				this.#debugging = false;
				break;
			}

			case 'debug-attached':
			case 'debug-continued':
			case 'debug-released': {
				break;
			}

			default: {
				return;
			}
		}

		this.screen.observeDebug(event);
	}

	updateFilters() {
		const label = [...this.#filter.map(filter => filePattern(filter)), ...this.#match.map(pattern => `--match=${pattern}`)].join(' ');
		this.screen.updateFilters(label, {
			'file-filter': this.#filter.map(filter => formatFilter(filePattern(filter))).join(' '),
			'title-filter': this.#match.map(pattern => formatFilter(pattern)).join(' '),
		});
	}

	matches(file, entry) {
		if (this.#filter.length > 0 && !applyTestFileFilter({
			cwd: this.#projectDir, filter: this.#filter.map(({pattern}) => pattern), testFiles: [file], treatFilterPatternsAsFiles: false,
		}).includes(file)) {
			return false;
		}

		if (this.#match.length === 0) {
			return true;
		}

		return entry
			? matcher.isMatch(entry.title ?? '', this.#match)
			: Boolean(this.#reporter.results.files.get(file)?.entries.some(item => matcher.isMatch(item.title ?? '', this.#match)));
	}

	invocation({filter = this.#filter, match = this.#match, watching = this.#watching, interactive = true} = {}) {
		const excluded = interactive ? resumeExcludedOptions : copyExcludedOptions;
		const options = this.#invocationOptions.filter(option => !excluded.has(option));
		return [resumeCommand(this.#projectDir),
			...options.map(value => shellArgument(value)),
			...watching ? ['--watch'] : [],
			...filter.map(item => {
				const negated = item.pattern.startsWith('!');
				const original = negated ? item.pattern.slice(1) : item.pattern;
				const pattern = normalizePattern(path.relative(this.#cwd, path.resolve(this.#projectDir, original)) || '.');
				return shellArgument(filePattern({...item, pattern: `${negated ? '!' : ''}${pattern}`}));
			}),
			...match.map(pattern => `--match=${shellArgument(pattern)}`),
			...this.#workerArgv.length > 0 ? ['--', ...this.#workerArgv.map(value => shellArgument(value))] : []].join(' ');
	}

	dispatch(action) { // eslint-disable-line complexity
		const {type} = action;
		if (type === 'copy-selection' || type === 'copy-failures') {
			this.#copyResults(action);
			return;
		}

		if (type === 'interrupt') {
			if (this.#closed) {
				return;
			}

			this.#pending = undefined;
			this.#closed = true;
			this.#interrupted = true;
			this.screen.close();
			this.#reporter.writeLine(`\nResume with: ${this.invocation()}`);
			process.exitCode = 1;
			this.onQuitWatch?.();
			this.#onDisconnect();
			if (this.#running) {
				if (this.screen.runStatus) {
					this.#reporter.writeInterruptedTests(this.screen.runStatus);
				}

				this.#api.abort();
			}

			this.#wake?.();
			return;
		}

		if (type === 'leave' || type === 'quit') {
			this.#pending = undefined;
			this.screen.close();
			if (this.#watching) {
				this.setWatching(false);
				this.onQuitWatch?.();
			}

			if (!this.#running) {
				this.#closed = true;
			}

			this.#wake?.();
			return;
		}

		if (type === 'watch') {
			this.setWatching(!this.#watching);
			if (this.#watching) {
				this.onWatch?.();
			} else {
				this.onQuitWatch?.();
			}

			this.#wake?.();
			return;
		}

		if (type === 'disconnect' || (type === 'debug' && this.#debugging)) {
			this.#onDisconnect();
			return;
		}

		if (type === 'continue-debug' && this.#debugging) {
			this.screen.setMessage('Continuing without waiting for detection');
			this.#api.continueDebug();
			return;
		}

		if (type === 'open-chrome' && this.#debugging && this.screen.canOpenChrome) {
			this.screen.setMessage('Opening Chrome');
			childProcess.execFile('open', ['-a', 'Google Chrome', 'chrome://inspect/#devices'], error => {
				if (this.#closed || !this.#debugging) {
					return;
				}

				this.screen.setMessage(error
					? 'Could not open Chrome; open chrome://inspect/#devices manually'
					: 'Opened Chrome');
				this.screen.render();
			});
			return;
		}

		if (selectionActions.has(type) && !action.file) {
			this.screen.setMessage('Select a test file first');
			return;
		}

		if (this.#debugging) {
			this.screen.setMessage('Disconnect the debugger before rerunning tests');
			return;
		}

		if (this.#running && messageWhileRunning(type)) {
			this.screen.setMessage(messageWhileRunning(type));
			return;
		}

		if (type === 'clear') {
			this.#reporter.results.clear();
			this.screen.resetRun();
			this.screen.resetSelection();
			this.screen.render();
			return;
		}

		if (type === 'file-filter' || type === 'title-filter') {
			try {
				const patterns = arrgv(action.value);
				if (type === 'title-filter') {
					this.#match = patterns;
				} else {
					this.#filter = patterns.map(pattern => {
						const split = splitPatternAndLineNumbers(pattern);
						return {...split, pattern: normalizePattern(split.pattern)};
					});
				}
			} catch (error) {
				this.screen.setMessage(`Invalid filter: ${error.message}`);
				return;
			}

			this.updateFilters();
			action = {type: 'rerun'};
		}

		this.#request(action);
	}

	runOptions(action) {
		action ??= {type: 'rerun'};
		const isAll = filterOverrideActions.has(action.type);
		const isSelection = selectionActions.has(action.type);
		const files = action.type === 'rerun-failures' ? failingFiles(this.#reporter.results) : (isSelection && action.file ? [action.file] : []);
		if (action.type === 'debug') {
			this.#debugging = true;
			this.screen.prepareDebug(action.title);
		}

		return {
			files,
			filter: isAll ? [] : this.#filter,
			runtimeOptions: {
				match: isAll ? [] : this.#match,
				exactTitle: isSelection ? action.title : undefined,
				updateSnapshots: action.type === 'update-snapshots',
				debug: action.type === 'debug' ? {port: 0} : undefined,
			},
		};
	}

	async next() {
		if (!this.#pending && !this.#closed && this.screen.isOpen) {
			await new Promise(resolve => {
				this.#wake = resolve;
			});
		}

		return this.takePending();
	}

	get running() {
		return this.#running;
	}

	get watching() {
		return this.#watching;
	}

	get closed() {
		return this.#closed;
	}

	get interrupted() {
		return this.#interrupted;
	}

	get debugging() {
		return this.#debugging;
	}

	get filter() {
		return this.#filter;
	}

	get match() {
		return this.#match;
	}
}
