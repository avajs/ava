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
import Interactive, {failingFiles, messageWhileRunning} from './interactive.js';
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
	['npm', 'npm exec -- ava'],
	['pnpm', 'pnpm exec ava'],
	['yarn', 'yarn exec ava'],
	['bun', 'bun x ava'],
]);

function resumeCommand(projectDir, reporter) {
	let manifest;
	try {
		const contents = fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8');
		manifest = JSON.parse(contents.replace(/^\u{FEFF}/u, ''));
	} catch (error) {
		if (error.code !== 'ENOENT') {
			reporter.writeLine('Could not read package.json for the resume command; using npx ava.');
		}

		return 'npx ava';
	}

	const packageManager = manifest?.devEngines?.packageManager;
	if (packageManager === undefined) {
		return 'npx ava';
	}

	const entries = Array.isArray(packageManager) ? packageManager : [packageManager];
	const names = new Set(entries.map(entry => entry?.name));
	if (names.size === 1 && packageManagerCommands.has(entries[0]?.name)) {
		return packageManagerCommands.get(entries[0].name);
	}

	reporter.writeLine('Could not determine a supported package manager from devEngines; using npx ava.');
	return 'npx ava';
}

export default class RunController {
	api;
	reporter;
	projectDir;
	stdin;
	stdout;
	invocationOptions;
	workerArgv;
	cwd;
	wasRaw;
	wasFlowing;
	pending;
	wake;
	running = false;
	watching = false;
	closed = false;
	interrupted = false;
	debugging = false;
	onWatch;
	onQuitWatch;
	onDisconnect;
	onRequest;
	stopNotices;
	currentRun;

	constructor({api, reporter, filter, match, projectDir, cwd = projectDir, stdin = process.stdin, stdout = reporter.reportStream, invocationOptions = [], workerArgv = []}) {
		Object.assign(this, {
			api, reporter, projectDir, cwd, stdin, stdout, invocationOptions, workerArgv,
		});
		this.filter = filter;
		this.match = match;
		this.screen = new Interactive({
			reporter, stdin, stdout, watching: false, onAction: action => this.dispatch(action),
		});
		this.screen.matchesFilter = (file, entry) => this.matches(file, entry);
		this.updateFilters();
		this.onKey = (text, key) => {
			if (text === 'i' && this.running && !this.screen.isOpen) {
				this.open();
			} else if (!this.screen.isOpen && key.ctrl && key.name === 'c') {
				this.dispatch({type: 'interrupt'});
			}
		};

		this.onSignal = () => this.dispatch({type: 'interrupt'});
		this.onExit = () => this.close();
		this.onDisconnect = () => this.api.disconnectDebug();
	}

	start() {
		this.wasRaw = this.stdin.isRaw;
		this.wasFlowing = this.stdin.readableFlowing;
		readline.emitKeypressEvents(this.stdin);
		this.stdin.setRawMode(true);
		this.stdin.resume();
		this.stdin.on('keypress', this.onKey);
		process.on('SIGINT', this.onSignal);
		process.once('exit', this.onExit);
		this.reporter.canInteract = true;
		this.stopNotices = this.reporter.notices?.subscribe(() => this.screen.noticesChanged());
	}

	close() {
		try {
			this.screen.close();
		} finally {
			this.stdin.off('keypress', this.onKey);
			process.off('SIGINT', this.onSignal);
			process.off('exit', this.onExit);
			this.stopNotices?.();
			this.stdin.setRawMode(this.wasRaw === true);
			if (!this.wasFlowing) {
				this.stdin.pause();
			}

			this.reporter.canInteract = false;
		}
	}

	open() {
		this.screen.watching = this.watching;
		this.screen.running = this.running;
		this.screen.debugging = this.debugging;
		if (!this.screen.isOpen) {
			this.screen.open();
		}
	}

	setRunning(running) {
		this.running = running;
		this.screen.running = running;
		this.screen.message = '';
		this.updateFilters();
		if (!running) {
			this.screen.reveal(true);
		}

		this.screen.render();
	}

	observe(event) {
		switch (event.type) {
			case 'debug-listening': {
				this.debugging = true;
				this.screen.debugging = true;
				this.screen.debugEndpoint = event.inspectorUrl;
				this.screen.debugPid = event.pid;
				this.screen.debugTitle = event.title ?? 'AVA';
				this.screen.debugPidAttach = event.pidAttach === true;
				this.screen.debugAttached = false;
				this.screen.showDebugView = true;
				this.screen.debugOffset = 0;
				this.screen.debugClipboardRequested = Boolean(this.stdout.isTTY && event.pid);
				if (this.screen.debugClipboardRequested) {
					const encoded = Buffer.from(String(event.pid)).toString('base64');
					this.stdout.write(`\u{1B}]52;c;${encoded}\u{7}`);
				}

				this.screen.message = 'Waiting for debugger';

				break;
			}

			case 'debug-attached': {
				this.screen.debugAttached = true;
				this.screen.message = this.screen.debugTestTitle === undefined
					? 'Debugger attached'
					: 'Debugger attached; pausing at the selected test';

				break;
			}

			case 'debug-continued': {
				this.screen.showDebugView = false;
				this.screen.message = 'Continued; resume in the debugger if paused';

				break;
			}

			case 'debug-disconnected': {
				this.debugging = false;
				this.screen.debugging = false;
				this.screen.debugEndpoint = undefined;
				this.screen.debugPid = undefined;
				this.screen.debugTitle = undefined;
				this.screen.debugTestTitle = undefined;
				this.screen.debugPidAttach = false;
				this.screen.debugClipboardRequested = false;
				this.screen.showDebugView = false;
				this.screen.message = event.reason === 'completed' ? 'Debug run completed' : 'Debugger disconnected';

				break;
			}

			case 'debug-released': {
				break;
			}

			default: {
				return;
			}
		}

		this.screen.screenLines = undefined;
		this.screen.render();
	}

	updateFilters() {
		this.screen.filterLabel = [...this.filter.map(filter => filePattern(filter)), ...this.match.map(pattern => `--match=${pattern}`)].join(' ');
		this.screen.filterInputs = {
			'file-filter': this.filter.map(filter => formatFilter(filePattern(filter))).join(' '),
			'title-filter': this.match.map(pattern => formatFilter(pattern)).join(' '),
		};
	}

	matches(file, entry) {
		if (this.filter.length > 0 && !applyTestFileFilter({
			cwd: this.projectDir, filter: this.filter.map(({pattern}) => pattern), testFiles: [file], treatFilterPatternsAsFiles: false,
		}).includes(file)) {
			return false;
		}

		if (this.match.length === 0) {
			return true;
		}

		return entry
			? matcher.isMatch(entry.title ?? '', this.match)
			: Boolean(this.reporter.results.files.get(file)?.entries.some(item => matcher.isMatch(item.title ?? '', this.match)));
	}

	invocation({filter = this.filter, match = this.match, watching = this.watching, interactive = true} = {}) {
		const excluded = new Set(['--watch', '--no-watch', '-w', ...interactive ? [] : ['--interactive', '--no-interactive', '-i']]);
		const options = this.invocationOptions.filter(option => !excluded.has(option));
		return [resumeCommand(this.projectDir, this.reporter),
			...options.map(value => shellArgument(value)),
			...watching ? ['--watch'] : [],
			...filter.map(item => {
				const negated = item.pattern.startsWith('!');
				const original = negated ? item.pattern.slice(1) : item.pattern;
				const pattern = normalizePattern(path.relative(this.cwd, path.resolve(this.projectDir, original)) || '.');
				return shellArgument(filePattern({...item, pattern: `${negated ? '!' : ''}${pattern}`}));
			}),
			...match.map(pattern => `--match=${shellArgument(pattern)}`),
			...this.workerArgv.length > 0 ? ['--', ...this.workerArgv.map(value => shellArgument(value))] : []].join(' ');
	}

	copyResults(action) {
		if (!this.stdout.isTTY) {
			this.screen.message = 'Copying results requires a terminal with clipboard support';
			return;
		}

		const blocks = [];
		const files = new Set();
		const copiedEntries = [];
		for (const [file, result] of this.reporter.results.files) {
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
			blocks.push(`## ${inlineCode(this.reporter.relativeFile(file))}`);
			for (const entry of entries) {
				const stale = result.stale || entry.stale ? ' [stale]' : '';
				const testHeading = `### ${markdownText(entry.title ?? entry.type)}${stale}`;
				const known = entry.knownFailing ? (entry.type === 'test-failed' ? ' (unexpected pass)' : ' (known failing)') : '';
				const status = `${entry.type.replaceAll('-', ' ')}${known}${entry.failurePhase ? ` (${entry.failurePhase})` : ''}`;
				blocks.push(`${testHeading}\n\n**Result:** ${markdownText(status)}`);
				for (const {heading, assertion, description, text, stack, language = 'text'} of this.reporter.formatResultComponents(entry)) {
					const title = `${markdownText(heading)}${assertion ? `: ${inlineCode(assertion)}` : ''}`;
					blocks.push([
						`#### ${title}`,
						...description ? [markdownText(description)] : [],
						...text ? [codeBlock(stack ? relativeStack(text, stack, this.projectDir) : text, language)] : [],
					].join('\n\n'));
				}
			}
		}

		if (blocks.length === 0) {
			this.screen.message = action.type === 'copy-failures' ? 'No failures to copy' : 'Select a test or file with results to copy';
			return;
		}

		const filter = [...files].map(file => ({pattern: path.relative(this.projectDir, file)}));
		const invocation = this.invocation({
			filter, match: [], watching: false, interactive: false,
		});
		const base = `Base path: ${inlineCode(this.projectDir)}. Relative file paths below are relative to this directory.`;
		const runDirectory = this.cwd === this.projectDir ? 'the base directory' : inlineCode(this.cwd);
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
		this.stdout.write(`\u{1B}]52;c;${encoded}\u{7}`);
		this.screen.message = action.type === 'copy-selection'
			? `Clipboard copy requested. Use ${colors.key('Y')} to copy all failures at once.`
			: 'Clipboard copy requested (terminal support required)';
	}

	request(action) {
		if (this.pending?.type !== 'run-all' || action.type === 'run-all') {
			this.pending = action;
		}

		this.onRequest?.();
		this.wake?.();
		this.wake = undefined;
	}

	dispatch(action) {
		const {type} = action;
		if (type === 'copy-selection' || type === 'copy-failures') {
			this.copyResults(action);
			return;
		}

		if (type === 'interrupt') {
			if (this.closed) {
				return;
			}

			this.pending = undefined;
			this.closed = true;
			this.interrupted = true;
			this.screen.close();
			this.reporter.writeLine(`\nResume with: ${this.invocation()}`);
			process.exitCode = 1;
			this.onQuitWatch?.();
			this.onDisconnect?.();
			if (this.running) {
				if (this.screen.runStatus) {
					this.reporter.writeInterruptedTests(this.screen.runStatus);
				}

				this.api.abort();
			}

			this.wake?.();
			return;
		}

		if (type === 'leave' || type === 'quit') {
			this.pending = undefined;
			this.screen.close();
			if (this.watching) {
				this.watching = false;
				this.screen.watching = false;
				this.reporter.watching = false;
				this.onQuitWatch?.();
			}

			if (!this.running) {
				this.closed = true;
			}

			this.wake?.();
			return;
		}

		if (type === 'watch') {
			this.watching = !this.watching;
			this.screen.watching = this.watching;
			this.reporter.watching = this.watching;
			if (this.watching) {
				this.onWatch?.();
			} else {
				this.onQuitWatch?.();
			}

			this.wake?.();
			return;
		}

		if (type === 'disconnect' || (type === 'debug' && this.debugging)) {
			this.onDisconnect?.();
			return;
		}

		if (type === 'continue-debug' && this.debugging) {
			this.screen.message = 'Continuing without waiting for detection';
			this.api.continueDebug();
			return;
		}

		if (type === 'open-chrome' && this.debugging && this.screen.canOpenChrome) {
			this.screen.message = 'Opening Chrome';
			childProcess.execFile('open', ['-a', 'Google Chrome', 'chrome://inspect/#devices'], error => {
				if (this.closed || !this.debugging) {
					return;
				}

				this.screen.message = error
					? 'Could not open Chrome; open chrome://inspect/#devices manually'
					: 'Opened Chrome';
				this.screen.render();
			});
			return;
		}

		if (['debug', 'rerun-selection'].includes(type) && !action.file) {
			this.screen.message = 'Select a test file first';
			return;
		}

		if (this.debugging) {
			this.screen.message = 'Disconnect the debugger before rerunning tests';
			return;
		}

		if (this.running && messageWhileRunning(type)) {
			this.screen.message = messageWhileRunning(type);
			return;
		}

		if (type === 'clear') {
			this.reporter.results.clear();
			this.screen.resetRun();
			this.screen.selected = 0;
			this.screen.expanded.clear();
			this.screen.render();
			return;
		}

		if (type === 'file-filter' || type === 'title-filter') {
			try {
				const patterns = arrgv(action.value);
				if (type === 'title-filter') {
					this.match = patterns;
				} else {
					this.filter = patterns.map(pattern => {
						const split = splitPatternAndLineNumbers(pattern);
						return {...split, pattern: normalizePattern(split.pattern)};
					});
				}
			} catch (error) {
				this.screen.message = `Invalid filter: ${error.message}`;
				return;
			}

			this.updateFilters();
			action = {type: 'rerun'};
		}

		this.request(action);
	}

	runOptions(action) {
		action ??= {type: 'rerun'};
		const isAll = ['run-all', 'rerun-failures', 'rerun-selection', 'debug'].includes(action.type);
		const isSelection = ['rerun-selection', 'debug'].includes(action.type);
		const files = action.type === 'rerun-failures' ? failingFiles(this.reporter.results) : (isSelection && action.file ? [action.file] : []);
		if (action.type === 'debug') {
			this.debugging = true;
			this.screen.debugging = true;
			this.screen.debugTestTitle = action.title;
		}

		return {
			files,
			filter: isAll ? [] : this.filter,
			runtimeOptions: {
				match: isAll ? [] : this.match,
				exactTitle: isSelection ? action.title : undefined,
				updateSnapshots: action.type === 'update-snapshots',
				debug: action.type === 'debug' ? {port: 0} : undefined,
			},
		};
	}

	async next() {
		if (!this.pending && !this.closed && this.screen.isOpen) {
			await new Promise(resolve => {
				this.wake = resolve;
			});
		}

		const action = this.pending;
		this.pending = undefined;
		return action;
	}
}
