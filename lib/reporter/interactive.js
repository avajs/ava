/* eslint-disable max-lines -- Interactive reporter is inherently long */
/* eslint-disable complexity -- Interactive reporter is inherently complex */
import {Buffer} from 'node:buffer';
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline';
import {stripVTControlCharacters} from 'node:util';

import cliTruncate from 'cli-truncate';
import figures from 'figures';
import plur from 'plur';
import sliceAnsi from 'slice-ansi';
import stringWidth from 'string-width';

import {chalk} from '../chalk.js';

import colors from './colors.js';
import {fileLink, linkStackLine} from './file-link.js';
import {attributionHint} from './format-output.js';
import {formatNotice} from './notices.js';
import {diagnosticTypes, outputTailLimit} from './result-model.js';
import formatSummary, {spinnerFrames} from './summary.js';

const failedTypes = new Set([
	'test-failed',
	'hook-failed',
	'worker-failed',
	'internal-error',
	'line-number-selection-error',
	'missing-ava-import',
	'shared-worker-error',
	'uncaught-exception',
	'unhandled-rejection',
	'process-exit',
]);
const testTypes = new Set(['pending', 'selected-test', 'test-passed', 'test-failed']);
const verticalKeys = new Set(['up', 'down']);
const pageKeys = new Set(['pageup', 'pagedown']);
const scrollKeys = verticalKeys.union(pageKeys);
const boundaryKeys = new Set(['home', 'end']);
const navigationKeys = scrollKeys.union(boundaryKeys);
const halfPageKeys = new Set(['u', 'd']);
const resultJumpKeys = new Set(['[', ']', '{', '}']);
const debugPassthroughKeys = new Set(['?', 'd', 'q']);
const completedTestTypes = new Set(['test-passed', 'test-failed']);
const outputIgnoredKeys = new Set(['return', 'space', 'left', 'right', 'home', 'end']);
const treeLevelKeys = new Set(['0', '1', '2', '3']);
const filterKeys = new Set(['/', 'p', 't']);
export const selectionActions = new Set(['rerun-selection', 'debug']);
const commandHints = {
	help: ['?', 'help'],
	helpKey: ['?', ''],
	closeHelp: ['?', 'close'],
	closeHelpEscape: ['Esc', 'close'],
	closeHelpPage: ['PgUp/PgDn', 'scroll'],
	results: ['Esc', 'results'],
	scroll: ['↑↓', 'scroll'],
	scrollKey: ['↑↓', ''],
	escapeKey: ['Esc', ''],
	chrome: ['o', 'open Chrome'],
	back: ['Esc', 'back'],
	continue: ['c', 'continue'],
	continueKey: ['c', ''],
	disconnect: ['d', 'disconnect'],
	disconnectKey: ['d', ''],
	quit: ['q', 'quit'],
	inline: ['q', 'inline'],
	quitKey: ['q', ''],
	watch: ['w', 'watch'],
	stopWatching: ['w', 'stop watching'],
	watchKey: ['w', ''],
	confirm: ['Enter', 'confirm'],
	cancel: ['Esc', 'cancel'],
	apply: ['Enter', 'apply'],
	clearFilter: ['Enter', 'clear filter'],
	emptyInput: ['Ctrl+u', 'empty input'],
	exitSearch: ['Esc', 'exit search'],
	search: ['Enter', 'search'],
	clearSearch: ['Ctrl+u', 'clear search'],
	matches: ['↑↓', 'matches'],
	scope: ['Tab', 'scope'],
	endpoint: ['e', 'endpoint'],
	endpointKey: ['e', ''],
	move: ['↑↓', 'move'],
	open: ['Enter', 'open'],
	startSearch: ['/', 'search'],
	monitorResults: ['s', 'results'],
	testMatches: ['{/}', 'matches'],
	failedMatches: ['[/]', 'failed matches'],
	expand: ['Enter', 'expand'],
	output: ['o', 'output'],
	copy: ['y', 'copy'],
	levels: ['0/1/2', 'levels'],
	runAllNext: ['a', 'run all next'],
	rerun: ['r', 'rerun'],
	notices: ['n', 'notices'],
	debug: ['d', 'debug'],
	clear: ['K', 'clear'],
};
const helpCommandHints = [commandHints.closeHelp, commandHints.closeHelpEscape, commandHints.closeHelpPage];
const noticeCommandHints = [commandHints.results, commandHints.scroll, commandHints.closeHelpPage];
const chromeCommandHints = [commandHints.chrome];
const confirmationCommandHints = [commandHints.confirm, commandHints.cancel];
const searchInputHints = [commandHints.exitSearch, commandHints.search, commandHints.clearSearch, commandHints.matches];
const scopedSearchInputHints = [...searchInputHints, commandHints.scope];
const searchCommandHints = [
	commandHints.exitSearch,
	commandHints.matches,
	commandHints.clearSearch,
	commandHints.testMatches,
	commandHints.failedMatches,
	commandHints.expand,
];
const scopedSearchCommandHints = [commandHints.exitSearch, commandHints.matches, commandHints.scope, ...searchCommandHints.slice(2)];
const applyFilterCommandHints = [commandHints.apply, commandHints.emptyInput, commandHints.cancel];
const clearFilterCommandHints = [commandHints.clearFilter, commandHints.emptyInput, commandHints.cancel];
const compactDebugCommandHints = [
	commandHints.helpKey,
	commandHints.escapeKey,
	commandHints.continueKey,
	commandHints.disconnectKey,
	commandHints.quitKey,
];
const compactPrimaryCommandHints = [commandHints.helpKey, commandHints.quitKey, commandHints.watchKey];
const resultCommandHints = [commandHints.move, commandHints.open, commandHints.startSearch];
const monitorCommandHints = [commandHints.results, commandHints.monitorResults];
const helpBindings = {
	navigation: [
		['↑/↓', 'Move selection'],
		['←/→', 'Close/open details'],
		['Home/End', 'First/last result'],
		['Enter/Space', 'Expand/collapse'],
		['0/1/2', 'Collapse all / open files / open test details'],
		['{/}', 'Previous/next test'],
		['[/]', 'Previous/next failure'],
		['PgUp/PgDn', 'Scroll details/help'],
		['Ctrl+u/d', 'Move half a page'],
	],
	views: [
		['/', 'Search results'],
		['Tab', 'Search current file/title filters or all results'],
		['Ctrl+u', 'Clear search'],
		['{/}', 'Search: previous/next match'],
		['[/]', 'Search: previous/next failed test match'],
		['Esc', 'Return/resume following'],
		['o', 'Reporter output'],
		['y', 'Copy selected test or file'],
		['Y', 'Copy all failures'],
		['n', 'Notices'],
		['s', 'Status/monitoring'],
		['e', 'Show debugger endpoint'],
		['?', 'Close help'],
	],
	rerun: [['r', 'Rerun filters'], ['R', 'Rerun selection']],
	completedRun: [['f', 'Rerun failing files'], ['u', 'Update snapshots'], ['K', 'Clear results']],
	filters: [['p', 'Edit file patterns'], ['t', 'Edit title patterns']],
};
const compactJetBrainsInstructions = ['  JetBrains: select', '  Attach to Node.js/Chrome'];
const jetBrainsInstructions = ['  JetBrains: Attach to Node.js/Chrome'];
const commands = {
	r: 'rerun', a: 'run-all', f: 'rerun-failures', u: 'update-snapshots',
	w: 'watch', q: 'leave', K: 'clear', d: 'debug', R: 'rerun-selection',
};
const runningMessages = new Map([
	['rerun', 'Run already in progress'],
	['rerun-failures', 'Rerunning failures is available after this run'],
	['update-snapshots', 'Updating snapshots is available after this run'],
	['clear', 'Clearing results is available after this run'],
	['debug', 'Debugging is available after this run'],
	['rerun-selection', 'Rerunning the selection is available after this run'],
]);
const unavailableMessages = new Set(runningMessages.values());
const statusOf = entry => entry.type === 'selected-test' ? (entry.skip ? 'skip' : 'todo') : entry.type;
const symbols = {
	pending: '◌', 'test-passed': '✓', 'test-failed': '✗', skip: '−', todo: '○',
};
const colorOf = entry => failedTypes.has(entry.type) || entry.knownFailing
	? colors.error
	: ({'test-passed': colors.pass, skip: colors.skip, todo: colors.todo}[statusOf(entry)] ?? colors.log);
const canExpand = entry => Boolean(entry.err || entry.logs?.length || entry.output?.length || entry.stack);
const isSameItem = (left, right) => left.file === right?.file && left.entry === right?.entry
	&& left.notice === right?.notice && left.notices === right?.notices;
const isSameOutputGroup = (left, right) => left.file === right.file && left.entry === right.entry
	&& left.section === right.section && left.label === right.label
	&& left.testFile === right.testFile;
const isSearchMatch = (item, search) => Boolean(item?.file
	&& (item.entry ? search.entries.has(item.entry) : search.files.has(item.file)));
const graphemes = new Intl.Segmenter(undefined, {granularity: 'grapheme'});

function linkNoticeLine(text, notice, projectDir, stream) {
	const file = notice.scope.type === 'file' ? notice.scope.testFile : undefined;
	for (const target of [file, ...notice.locations ?? []]) {
		if (!target) {
			continue;
		}

		const names = [sanitize(target), projectDir ? sanitize(path.relative(projectDir, target)) : ''];
		const name = names.find(name => name && text.includes(name));
		if (name) {
			text = text.replace(name, () => fileLink(target, name, stream));
		}
	}

	return text;
}

const collectExcerpts = locations => ({source, excerpts = []}) => {
	for (const excerpt of excerpts) {
		locations.set(excerpt.index, {...excerpt, source});
	}
};

function linkDetailLine(text, entry, {reporter, stdout}, excerpt) {
	if (excerpt && sanitize(excerpt.text).trim() === sanitize(text).trim().replace(/^│\s*/u, '')) {
		return fileLink(excerpt.source.file, text, stdout, {line: excerpt.line, column: 1});
	}

	const source = entry?.err?.source ?? entry?.declarationSource;
	if (source?.file) {
		const name = sanitize(reporter.relativeFile(source.file));
		const plain = stripVTControlCharacters(text).trimStart().replace(/^│\s*/u, '');
		if (name && plain.startsWith(name)) {
			text = text.replace(name, () => fileLink(source.file, name, stdout, source));
		}
	}

	const stack = entry?.err?.stack ?? entry?.stack;
	return typeof stack === 'string' ? linkStackLine(text, stdout, stack) : text;
}

function linkDiagnosticLine(text, entry, file, {reporter, stdout}) {
	if (!file || !diagnosticTypes.has(entry?.type)) {
		return text;
	}

	const name = sanitize(reporter.relativeFile(file));
	return name ? text.replace(name, () => fileLink(file, name, stdout)) : text;
}

function anchoredOutputOffset(previous, current, offset) {
	if (!previous || offset < 0 || offset >= previous.length) {
		return offset;
	}

	let anchorIndex = offset;
	while (anchorIndex < previous.length && !previous[anchorIndex].file && !previous[anchorIndex].section) {
		anchorIndex++;
	}

	const anchor = previous[anchorIndex];
	if (!anchor) {
		return offset;
	}

	const before = previous.slice(0, anchorIndex).filter(line => isSameOutputGroup(line, anchor));
	const matches = current.flatMap((line, index) => isSameOutputGroup(line, anchor) ? [index] : []);
	const sameText = matches.filter(index => current[index].text === anchor.text);
	const occurrence = before.filter(line => line.text === anchor.text).length;
	const index = sameText[occurrence] ?? matches[Math.min(before.length, matches.length - 1)];
	return index === undefined ? offset : index + offset - anchorIndex;
}

function wrapNoticeText(text, width) {
	const lines = [];
	let offset = 0;
	for (const line of stripVTControlCharacters(text).split('\n')) {
		let current = '';
		for (const {segment} of graphemes.segment(line)) {
			const next = current + segment;
			if (current && stringWidth(next) > width) {
				const end = offset + stringWidth(current);
				lines.push(sliceAnsi(text, offset, end));
				offset = end;
				current = segment;
			} else {
				current = next;
			}
		}

		const end = offset + stringWidth(current);
		lines.push(current ? sliceAnsi(text, offset, end) : '');
		offset = end + 1;
	}

	return lines;
}

export function failingFiles(results) {
	return [...results.files].filter(([, result]) => result.entries.some(entry => failedTypes.has(entry.type))).map(([file]) => file);
}

export const messageWhileRunning = type => runningMessages.get(type);

const sanitize = value => [...stripVTControlCharacters(String(value))].map(character => {
	const code = character.codePointAt(0);
	return code < 32 || (code >= 127 && code <= 159) ? ' ' : character;
}).join('');

function sanitizeStyled(value) {
	const text = String(value);
	if (chalk.level === 0) {
		return sanitize(text);
	}

	// Only SGR styling is safe to retain from formatted details.
	// eslint-disable-next-line regexp/no-control-character
	const sgr = new RegExp(String.raw`${String.fromCodePoint(0x1B)}\[[\d:;]*m`, 'g');
	let result = '';
	let offset = 0;
	for (const match of text.matchAll(sgr)) {
		result += sanitize(text.slice(offset, match.index)) + match[0];
		offset = match.index + match[0].length;
	}

	result += sanitize(text.slice(offset));
	return offset === 0 ? result : chalk.reset(result);
}

function highlight(value, query) {
	if (!query || chalk.level === 0) {
		return value;
	}

	const plain = stripVTControlCharacters(value);
	const needle = [...query].map(character => String.raw`\^$.*+?()[]{}|`.includes(character) ? `\\${character}` : character).join('');
	const found = plain.matchAll(new RegExp(needle, 'giu')).toArray();
	if (found.length === 0) {
		return value;
	}

	const segments = [...graphemes.segment(plain)];
	const matches = [];
	for (const match of found) {
		const start = segments.findLast(segment => segment.index <= match.index).index;
		const end = segments.find(segment => segment.index >= match.index + match[0].length)?.index ?? plain.length;
		const previous = matches.at(-1);
		if (previous && start <= previous[1]) {
			previous[1] = Math.max(end, previous[1]);
		} else {
			matches.push([start, end]);
		}
	}

	// eslint-disable-next-line regexp/no-control-character
	const sgr = new RegExp(String.raw`${String.fromCodePoint(0x1B)}\[[\d:;]*m`, 'g');
	let offset = 0;
	let textOffset = 0;
	let result = '';
	const addText = text => {
		let position = 0;
		for (const [start, end] of matches) {
			const from = Math.max(0, start - textOffset);
			const to = Math.min(text.length, end - textOffset);
			if (from >= to) {
				continue;
			}

			result += text.slice(position, from) + chalk.inverse(text.slice(from, to));
			position = to;
		}

		result += text.slice(position);
		textOffset += text.length;
	};

	for (const match of value.matchAll(sgr)) {
		addText(value.slice(offset, match.index));
		result += match[0];
		offset = match.index + match[0].length;
	}

	addText(value.slice(offset));
	return result;
}

const formatKey = key => colors.key(key);
const plainHint = ([key, label]) => label ? `${key} ${label}` : key;

function formatHints(hints, width) {
	const visible = [];
	let length = 0;
	for (const hint of hints) {
		const candidate = length + (visible.length > 0 ? 3 : 0) + plainHint(hint).length;
		if (candidate > width) {
			continue;
		}

		visible.push(hint);
		length = candidate;
	}

	return visible.map(([key, label]) => `${formatKey(key)}${label ? ` ${label}` : ''}`).join(chalk.dim(' · '));
}

export default class Interactive {
	#onAction;
	#matchesFilter;
	#onEnd = () => this.#onAction({type: 'quit'});
	#onInterrupt = () => this.#onAction({type: 'interrupt'});
	#onResize = () => this.render();
	#onExit = () => this.close();
	#onKeypress = (text, key = {}) => {
		try {
			this.handleKey(text, key);
			this.render();
		} catch (error) {
			this.close();
			throw error;
		}
	};
	#onTerminate = () => {
		this.close();
		process.kill(process.pid, 'SIGTERM');
	};
	#onHangup = () => {
		this.close();
		process.kill(process.pid, 'SIGHUP');
	};
	#reporter;
	#stdin;
	#stdout;
	#watching;
	#offset = 0;
	#inputTouched = false;
	#autoExpanded;
	#wasRaw = false;
	#wasFlowing = false;
	#manualScroll = false;
	#noticeFocus;
	#noticeOffset = 0;
	#stderrTail = Buffer.alloc(0);
	#timer;
	#originalReportStream;
	#previousOutputLines;
	#searchSaved;
	#searchOverrides = new Map();
	#completions = [];
	#selectedItem;
	#lastSelected;
	#screenWidth;
	#screenHeight;
	#selected = 0;
	#query = '';
	#mode = '';
	#input = '';
	#help = false;
	#helpOffset = 0;
	#debugOffset = 0;
	#collapsed = new Set();
	#expanded = new Set();
	#message = '';
	#isOpen = false;
	#running = false;
	#runStatus;
	#frame = 0;
	#showOutput = false;
	#showNotices = false;
	#originalStdStream;
	#outputOffset = 0;
	#following = true;
	#searching = false;
	#filteredSearch = true;
	#confirmation;
	#buffered = new Set();
	#monitoring = [];
	#showMonitor = false;
	#debugging = false;
	#debugEndpoint;
	#debugPid;
	#debugTitle;
	#debugTestTitle;
	#canOpenChrome = process.platform === 'darwin';
	#debugPidAttach = false;
	#debugAttached = false;
	#debugClipboardRequested = false;
	#showDebugView = false;
	#filterLabel = '';
	#filterInputs = {'file-filter': '', 'title-filter': ''};
	#screenLines;

	constructor({reporter, stdin, stdout, watching, onAction, matchesFilter = () => true}) {
		this.#reporter = reporter;
		this.#stdin = stdin;
		this.#stdout = stdout;
		this.#watching = watching;
		this.#onAction = onAction;
		this.#matchesFilter = matchesFilter;
	}

	#handleHelpKey(text, key) {
		if (text === '?' || key.name === 'escape') {
			this.#help = false;
		} else if (pageKeys.has(key.name)) {
			this.#helpOffset += (key.name === 'pageup' ? -1 : 1) * Math.max(1, (this.#stdout.rows || 24) - 5);
		}
	}

	#bodyHeight(footer, noticeCount = this.#reporter.notices?.unreadCount ?? 0) {
		return Math.max(1, (this.#stdout.rows || 24) - 5 - Number(Boolean(footer)) - Number(noticeCount > 0));
	}

	#handleDebugKey(text, key) {
		if (key.name === 'escape') {
			this.#showDebugView = false;
			return true;
		}

		if (text === 'c') {
			this.#onAction({type: 'continue-debug'});
			return true;
		}

		if (text === 'o' && this.canOpenChrome) {
			this.#onAction({type: 'open-chrome'});
			return true;
		}

		if (scrollKeys.has(key.name)) {
			const step = pageKeys.has(key.name) ? this.#bodyHeight(this.#message) : 1;
			this.#debugOffset += (key.name === 'up' || key.name === 'pageup' ? -1 : 1) * step;
			return true;
		}

		return !debugPassthroughKeys.has(text);
	}

	#handleNoticesKey(text, key) {
		if (text === 'n' || key.name === 'escape') {
			this.#showNotices = false;
		} else if (text === '?') {
			this.#help = true;
			this.#helpOffset = 0;
		} else if (text === 'q') {
			this.#onAction({type: 'leave'});
		} else if (scrollKeys.has(key.name)) {
			const step = pageKeys.has(key.name) ? Math.max(1, (this.#stdout.rows || 24) - 5) : 1;
			this.#noticeOffset += (key.name === 'up' || key.name === 'pageup' ? -1 : 1) * step;
		} else if (boundaryKeys.has(key.name)) {
			this.#noticeOffset = key.name === 'home' ? 0 : Number.MAX_SAFE_INTEGER;
		}
	}

	#handleInputKey(text, key) {
		if (this.#mode === 'search' && verticalKeys.has(key.name)) {
			this.#following = false;
			this.searchMove(key.name === 'up' ? -1 : 1);
			return;
		}

		const previousInput = this.#input;
		if (key.ctrl && key.name === 'u') {
			this.#input = '';
		} else {
			switch (key.name) {
				case 'escape': {
					if (this.#mode === 'search') {
						this.#endSearch();
					}

					this.#mode = '';

					break;
				}

				case 'return': {
					const mode = this.#mode;
					const input = this.#input;
					this.#mode = '';
					if (mode === 'search') {
						this.#searching = true;
					} else {
						this.#onAction({type: mode, value: input});
					}

					break;
				}

				case 'backspace': {
					const last = graphemes.segment(this.#input).containing(this.#input.length - 1);
					this.#input = this.#input.slice(0, last?.index ?? 0);

					break;
				}

				default: {
					if (text && !key.ctrl && !key.meta && text >= ' ') {
						this.#input += text;
					}
				}
			}
		}

		this.#inputTouched ||= this.#input !== previousInput;
		if (this.#mode !== 'search') {
			return;
		}

		this.#query = this.#input;
		if (this.#input !== previousInput) {
			this.#searchOverrides.clear();
		}

		this.#refreshSearch();
		const items = this.items({includeCollapsed: true});
		this.#selectSearchResult(items[this.searchMatches(items)[0]]);
	}

	#refreshSearch() {
		if (!this.#searchSaved) {
			return;
		}

		const selected = this.items()[this.#selected];
		const search = this.searchState();
		for (const file of this.#reporter.results.files.keys()) {
			if (this.#searchOverrides.get(file) ?? !search.files.has(file)) {
				this.#collapsed.add(file);
			} else {
				this.#collapsed.delete(file);
			}
		}

		const visible = this.items();
		const index = visible.findIndex(item => isSameItem(item, selected));
		const isSelectedMatch = isSearchMatch(selected, search);
		const firstMatch = visible.findIndex(item => isSearchMatch(item, search));
		this.#selected = isSelectedMatch && index !== -1 ? index : Math.max(0, firstMatch);
		this.#selectedItem = visible[this.#selected];
	}

	#endSearch() {
		this.#closeAutoExpanded();
		if (this.#searchSaved) {
			const selected = this.items()[this.#selected];
			this.#collapsed = this.#searchSaved.collapsed;
			this.#expanded = this.#searchSaved.expanded;
			this.#searchSaved = undefined;
			this.#searchOverrides.clear();
			const visible = this.items();
			const index = visible.findIndex(item => isSameItem(item, selected));
			const fileIndex = visible.findIndex(item => item.file === selected?.file && !item.entry);
			this.#selected = Math.max(0, index === -1 ? fileIndex : index);
			this.#selectedItem = visible[this.#selected];
		}

		this.#query = '';
		this.#searching = false;
	}

	#setTreeLevel(level) {
		const files = [...this.#reporter.results.files];
		const apply = (collapsed, expanded) => {
			for (const [file, result] of files) {
				if (level === 0) {
					collapsed.add(file);
				} else {
					collapsed.delete(file);
				}

				for (const entry of result.entries) {
					if (level === 2 && canExpand(entry)) {
						expanded.add(entry);
					} else {
						expanded.delete(entry);
					}
				}
			}
		};

		const selected = this.items()[this.#selected];
		this.#autoExpanded = undefined;
		apply(this.#collapsed, this.#expanded);
		if (this.#searchSaved) {
			apply(this.#searchSaved.collapsed, this.#searchSaved.expanded);
			for (const [file] of files) {
				this.#searchOverrides.set(file, level === 0);
			}
		}

		const visible = this.items();
		const index = visible.findIndex(item => isSameItem(item, selected));
		const fileIndex = visible.findIndex(item => item.file === selected?.file && !item.entry);
		this.#selected = Math.max(0, index === -1 ? fileIndex : index);
		this.#selectedItem = visible[this.#selected];
	}

	#selectSearchResult(item) {
		if (!item) {
			return;
		}

		this.#closeAutoExpanded();
		if (item.entry) {
			this.#collapsed.delete(item.file);
			if (this.#searchSaved) {
				this.#searchOverrides.set(item.file, false);
			}
		}

		this.#selected = this.items().findIndex(visible => isSameItem(visible, item));
		this.#selectedItem = item;
		this.#autoExpand(item.entry);
	}

	#searchFooter(query, width) {
		const isCompact = width < 45;
		const filtered = this.#filterLabel && this.#filteredSearch;
		const label = isCompact ? '' : 'Search: ';
		const scope = filtered ? (isCompact ? 'filtered' : 'current filters') : (isCompact ? 'all' : 'all results');
		const suffix = ` · Scope: ${scope}`;
		const term = cliTruncate(`/${sanitize(query)}`, Math.max(0, width - label.length - suffix.length));
		return `${chalk.dim(label)}${chalk.cyan.bold(term)}${chalk.dim(suffix)}`;
	}

	#moveTo(predicate, direction) {
		const previous = this.items()[this.#selected];
		const items = this.items({includeCollapsed: true});
		const selected = items.findIndex(item => isSameItem(item, previous));
		for (let index = selected + direction; index >= 0 && index < items.length; index += direction) {
			const item = items[index];
			if (predicate(item)) {
				this.#closeAutoExpanded();
				if (previous?.entry) {
					this.#expanded.delete(previous.entry);
				}

				this.#collapsed.delete(item.file);
				this.#autoExpand(item.entry);

				this.#selected = this.items().findIndex(visible => isSameItem(visible, item));
				this.#selectedItem = item;
				this.#lastSelected = this.#selected;
				return;
			}
		}
	}

	#closeAutoExpanded() {
		if (!this.#autoExpanded) {
			return;
		}

		this.#expanded.delete(this.#autoExpanded);
		this.#autoExpanded = undefined;
	}

	#autoExpand(entry) {
		if (!(entry && !this.#expanded.has(entry) && (entry.message !== undefined || canExpand(entry)))) {
			return;
		}

		this.#expanded.add(entry);
		this.#autoExpanded = entry;
	}

	#openNotices(notice) {
		this.#showNotices = true;
		this.#showOutput = false;
		this.#showMonitor = false;
		this.#noticeOffset = 0;
		this.#noticeFocus = notice;
		this.#reporter.notices.markViewed();
	}

	#toggle(item, mode = 'toggle') {
		if (!item) {
			return;
		}

		const detail = item.entry;
		if (item.entry && !canExpand(item.entry)) {
			return;
		}

		const set = detail ? this.#expanded : this.#collapsed;
		if (detail === this.#autoExpanded) {
			this.#autoExpanded = undefined;
		}

		const value = detail ?? item.file;
		const shouldAdd = mode === 'toggle' ? !set.has(value) : mode === (detail ? 'open' : 'close');
		if (shouldAdd) {
			set.add(value);
		} else {
			set.delete(value);
		}

		if (!this.#searchSaved) {
			return;
		}

		const saved = detail ? this.#searchSaved.expanded : this.#searchSaved.collapsed;
		if (!detail) {
			this.#searchOverrides.set(value, shouldAdd);
		}

		if (shouldAdd) {
			saved.add(value);
		} else {
			saved.delete(value);
		}
	}

	get debugViewVisible() {
		return Boolean(this.#showDebugView && this.#debugEndpoint && !this.#debugAttached);
	}

	get isOpen() {
		return this.#isOpen;
	}

	get originalStdStream() {
		return this.#originalStdStream;
	}

	get canOpenChrome() {
		return this.#canOpenChrome;
	}

	get debugging() {
		return this.#debugging;
	}

	get runStatus() {
		return this.#runStatus;
	}

	get screenLines() {
		return this.#screenLines?.slice();
	}

	get selected() {
		return this.#selected;
	}

	get message() {
		return this.#message;
	}

	get running() {
		return this.#running;
	}

	get watching() {
		return this.#watching;
	}

	get query() {
		return this.#query;
	}

	get mode() {
		return this.#mode;
	}

	get input() {
		return this.#input;
	}

	get help() {
		return this.#help;
	}

	get helpOffset() {
		return this.#helpOffset;
	}

	get outputOffset() {
		return this.#outputOffset;
	}

	get following() {
		return this.#following;
	}

	get searching() {
		return this.#searching;
	}

	get filteredSearch() {
		return this.#filteredSearch;
	}

	get confirmation() {
		return this.#confirmation;
	}

	get showOutput() {
		return this.#showOutput;
	}

	get showNotices() {
		return this.#showNotices;
	}

	get showMonitor() {
		return this.#showMonitor;
	}

	get filterInputs() {
		return {...this.#filterInputs};
	}

	get debugPid() {
		return this.#debugPid;
	}

	get debugTitle() {
		return this.#debugTitle;
	}

	get debugTestTitle() {
		return this.#debugTestTitle;
	}

	get debugPidAttach() {
		return this.#debugPidAttach;
	}

	get debugAttached() {
		return this.#debugAttached;
	}

	get debugClipboardRequested() {
		return this.#debugClipboardRequested;
	}

	get showDebugView() {
		return this.#showDebugView;
	}

	setRunning(running) {
		this.#running = running;
	}

	setWatching(watching) {
		this.#watching = watching;
	}

	setMessage(message) {
		this.#message = message;
	}

	setRunStatus(status) {
		this.#runStatus = status;
	}

	updateFilters(label, inputs) {
		this.#filterLabel = label;
		this.#filterInputs = inputs;
	}

	resetSelection() {
		this.#selected = 0;
		this.#expanded.clear();
	}

	invalidate() {
		this.#screenLines = undefined;
	}

	prepareDebug(title) {
		this.#debugging = true;
		this.#debugTestTitle = title;
	}

	observeDebug(event) {
		switch (event.type) {
			case 'debug-listening': {
				this.#debugging = true;
				this.#debugEndpoint = event.inspectorUrl;
				this.#debugPid = event.pid;
				this.#debugTitle = event.title ?? 'AVA';
				this.#debugPidAttach = event.pidAttach === true;
				this.#debugAttached = false;
				this.#showDebugView = true;
				this.#debugOffset = 0;
				this.#debugClipboardRequested = Boolean(this.#stdout.isTTY && event.pid);
				if (this.#debugClipboardRequested) {
					const encoded = Buffer.from(String(event.pid)).toString('base64');
					this.#stdout.write(`\u{1B}]52;c;${encoded}\u{7}`);
				}

				this.#message = 'Waiting for debugger';
				break;
			}

			case 'debug-attached': {
				this.#debugAttached = true;
				this.#message = this.#debugTestTitle === undefined
					? 'Debugger attached'
					: 'Debugger attached; pausing at the selected test';
				break;
			}

			case 'debug-continued': {
				this.#showDebugView = false;
				this.#message = 'Continued; resume in the debugger if paused';
				break;
			}

			case 'debug-disconnected': {
				this.#debugging = false;
				this.#debugEndpoint = undefined;
				this.#debugPid = undefined;
				this.#debugTitle = undefined;
				this.#debugTestTitle = undefined;
				this.#debugPidAttach = false;
				this.#debugClipboardRequested = false;
				this.#showDebugView = false;
				this.#message = event.reason === 'completed' ? 'Debug run completed' : 'Debugger disconnected';
				break;
			}

			case 'debug-released': {
				break;
			}

			default: {
				return;
			}
		}

		this.invalidate();
		this.render();
	}

	open() {
		this.#wasRaw = this.#stdin.isRaw === true;
		this.#wasFlowing = this.#stdin.readableFlowing === true;
		readline.emitKeypressEvents(this.#stdin);
		this.#stdin.setRawMode(true);
		this.#stdin.resume();
		this.#stdin.on('keypress', this.#onKeypress);
		this.#stdin.on('end', this.#onEnd);
		this.#stdout.on('resize', this.#onResize);
		process.once('exit', this.#onExit);
		process.once('SIGINT', this.#onInterrupt);
		process.once('SIGTERM', this.#onTerminate);
		process.once('SIGHUP', this.#onHangup);
		this.#isOpen = true;
		try {
			this.#screenLines = undefined;
			this.captureOutput();
			this.#stdout.write('\u{1B}[?1049h\u{1B}[?25l');
			this.render();
			this.#timer = setInterval(() => {
				if (!(this.#running || this.#watching || this.#debugging)) {
					return;
				}

				this.reveal();
				this.render();
			}, 100);
			this.#timer.unref();
		} catch (error) {
			this.close();
			throw error;
		}
	}

	close() {
		if (!this.#isOpen) {
			return;
		}

		this.#isOpen = false;
		clearInterval(this.#timer);
		process.off('exit', this.#onExit);
		process.off('SIGINT', this.#onInterrupt);
		process.off('SIGTERM', this.#onTerminate);
		process.off('SIGHUP', this.#onHangup);
		this.#stdin.off('keypress', this.#onKeypress);
		this.#stdin.off('end', this.#onEnd);
		this.#stdout.off('resize', this.#onResize);
		try {
			this.#stdin.setRawMode(this.#wasRaw);
			if (!this.#wasFlowing) {
				this.#stdin.pause();
			}

			this.#stdout.write('\u{1B}[?25h\u{1B}[?1049l');
		} finally {
			this.restoreOutput();
		}
	}

	observe(event) {
		if (this.#searchSaved) {
			this.#refreshSearch();
		}

		if (!completedTestTypes.has(event.type)) {
			return;
		}

		const entry = this.#reporter.results.files.get(event.testFile)?.entries.find(item => item.title === event.title && !item.stale);
		if (!entry) {
			return;
		}

		if (event.type === 'test-failed') {
			this.#buffered.delete(entry);
			this.#completions = this.#completions.filter(item => item !== entry);
			if (this.#following) {
				this.#selected = Math.max(0, this.items().findIndex(item => item.entry === entry));
			}
		} else {
			this.#completions.push(entry);
			this.#buffered.add(entry);
		}
	}

	reveal(shouldFlush = false) {
		const count = shouldFlush ? this.#completions.length : Math.max(1, Math.ceil(this.#completions.length / 10));
		for (const entry of this.#completions.splice(0, count)) {
			this.#buffered.delete(entry);
			if (!this.#following) {
				continue;
			}

			const index = this.items().findIndex(item => item.entry === entry);
			if (index !== -1) {
				this.#selected = index;
			}
		}
	}

	resetRun() {
		this.#completions = [];
		this.#buffered.clear();
		this.#stderrTail = Buffer.alloc(0);
	}

	monitor(text, paths = []) {
		let line = sanitize(text);
		for (const file of new Set(paths)) {
			const filename = sanitize(file);
			if (!filename) {
				continue;
			}

			const absolute = this.#reporter.projectDir ? path.resolve(this.#reporter.projectDir, file) : file;
			line = line.replaceAll(filename, () => fileLink(absolute, chalk.cyan(filename), this.#stdout));
		}

		this.#monitoring.push(line);
		this.#monitoring = this.#monitoring.slice(-1000);
	}

	noticesChanged() {
		if (this.#showNotices) {
			this.#reporter.notices.markViewed();
		}

		if (this.#selectedItem) {
			const index = this.items().findIndex(item => item.file === this.#selectedItem.file
				&& item.entry === this.#selectedItem.entry && item.notice === this.#selectedItem.notice && item.notices === this.#selectedItem.notices);
			if (index !== -1) {
				this.#selected = index;
				this.#lastSelected = index;
			}
		}

		this.render();
	}

	captureOutput() {
		const reporter = this.#reporter;
		if (!reporter.reportStream) {
			return;
		}

		reporter.clearProgress?.();
		clearInterval(reporter.progressTimer);
		reporter.progressTimer = undefined;
		reporter.ensureEmptyLine?.();
		this.#originalReportStream = reporter.reportStream;
		this.#originalStdStream = reporter.stdStream;
		const capture = (stream, index) => ({
			isTTY: false,
			get columns() {
				return stream.columns;
			},
			cork() {},
			uncork() {},
			write: chunk => {
				if (index === 1) {
					this.#stderrTail = Buffer.from(Buffer.concat([this.#stderrTail, Buffer.from(chunk)]).subarray(-outputTailLimit));
				}

				return true;
			},
		});
		reporter.reportStream = capture(this.#originalReportStream, 0);
		if (this.#originalStdStream?.isTTY) {
			reporter.stdStream = capture(this.#originalStdStream, 1);
		}

		reporter.interactive = this;
	}

	restoreOutput() {
		if (!this.#originalReportStream) {
			return;
		}

		const reportStream = this.#originalReportStream;
		const stdStream = this.#originalStdStream;
		const stderrTail = this.#stderrTail;
		this.#reporter.interactive = undefined;
		this.#reporter.reportStream = reportStream;
		this.#reporter.stdStream = stdStream;
		this.#originalReportStream = undefined;
		this.#originalStdStream = undefined;
		this.#stderrTail = Buffer.alloc(0);
		try {
			if (this.#running && this.#runStatus?.pendingTestsLogs) {
				this.#reporter.results.updatePendingLogs(this.#runStatus.pendingTestsLogs);
			}

			const output = this.outputLines();
			const lines = output
				.filter(line => line.section !== 'stream-output'
					&& (line.section !== 'worker-output' || (stdStream?.isTTY && (stderrTail.length === 0 || !line.workerOutput))))
				.map(line => line.text);
			if (lines[0] === '') {
				lines.shift();
			}

			reportStream.write([...lines, ''].join('\n'));
			this.#reporter.lastLineIsEmpty = lines.length === 0 || lines.at(-1) === '';
			this.#reporter.lastOutputWasNotice = false;
			if (stderrTail.length > 0) {
				stdStream.write(stderrTail);
			}

			const {selectionInsights, stats} = this.#reporter;
			// A run that selected no files has no stats, but its summary explains why.
			this.#reporter.writeSummary({running: this.#running || !selectionInsights || (!stats && selectionInsights.selectionCount > 0)});
			if (!this.#running) {
				this.#reporter.writeNotices();
			}
		} finally {
			if (this.#running) {
				this.#reporter.startProgress?.();
			}
		}
	}

	items({includeCollapsed = false} = {}) {
		const items = [];
		for (const [file, result] of this.#reporter.results.files) {
			const name = sanitize(this.#reporter.relativeFile(file));
			const {entries} = result;

			let state = '';
			if (result.stale) {
				state = ' ~ stale';
			} else if (result.finished && result.entries.some(entry => entry.stale)) {
				state = ' ~ partial';
			}

			const activity = !result.finished && !result.stale ? `${colors.log('◌')} ` : '';
			items.push({file, text: `${colors.title(`${this.#collapsed.has(file) ? '▶' : '▼'} ${activity}${name}`)}${chalk.dim(state)}`});
			if (!includeCollapsed && this.#collapsed.has(file)) {
				continue;
			}

			for (const entry of entries) {
				const status = this.#buffered.has(entry) ? 'pending' : statusOf(entry);
				const expanded = this.#expanded.has(entry);
				const color = status === 'pending' ? colors.log : colorOf(entry);
				const marker = canExpand(entry) ? (expanded ? '▼' : '▶') : '■';
				const title = !this.#buffered.has(entry) && this.#reporter.formatResultTitle
					? sanitizeStyled(this.#reporter.formatResultTitle(entry))
					: `${color(symbols[status] ?? '✗')} ${sanitize(entry.title ?? entry.type)}`;
				let text = `  ${marker} ${title}${entry.stale ? ' ~' : ''}`;
				if (entry.stale || result.stale) {
					text = chalk.dim(text);
					if (!entry.stale) {
						text += ' ~';
					}
				}

				items.push({
					file, entry, text, failed: failedTypes.has(entry.type),
				});
			}
		}

		return items;
	}

	searchMatches(items = this.items()) {
		return items.map((item, index) => {
			if (!item.file || (this.#filteredSearch && !this.#matchesFilter(item.file, item.entry))) {
				return -1;
			}

			const details = item.entry ? this.#reporter.formatResultDetails(item.entry) : '';
			const title = item.entry && this.#reporter.formatDiagnosticMessage?.(item.entry);
			const text = `${this.#reporter.relativeFile(item.file)} ${title ?? item.entry?.title ?? ''} ${stripVTControlCharacters(details)}`;
			return text.toLowerCase().includes(this.#query.toLowerCase()) ? index : -1;
		}).filter(index => index !== -1);
	}

	searchState(items = this.items({includeCollapsed: true})) {
		const matches = this.searchMatches(items).map(index => items[index]);
		return {
			files: new Set(matches.filter(item => item.file).map(item => item.file)),
			entries: new Set(matches.filter(item => item.entry).map(item => item.entry)),
		};
	}

	searchMove(direction, predicate = () => true) {
		const current = this.items()[this.#selected];
		const items = this.items({includeCollapsed: true});
		const selected = items.findIndex(item => isSameItem(item, current));
		const matches = this.searchMatches(items).filter(index => predicate(items[index]));
		const next = direction > 0 ? matches.find(index => index > selected) : matches.findLast(index => index < selected);
		const index = next ?? (direction > 0 ? matches[0] : matches.at(-1));
		this.#selectSearchResult(items[index]);
	}

	outputLines() {
		const lines = [];
		const separate = () => {
			if (lines.length > 0 && lines.at(-1).text !== '') {
				lines.push({text: ''});
			}
		};

		for (const file of this.#reporter.results.files.keys()) {
			separate();
			const name = sanitize(this.#reporter.relativeFile(file));
			for (const {entry, index, text, excerpt} of this.#reporter.formatFileResults(file, {all: true, stream: this.#stdout, name})) {
				if (entry) {
					const safe = sanitizeStyled(text);
					const linked = index === 0
						? linkDiagnosticLine(safe, entry, file, {reporter: this.#reporter, stdout: this.#stdout})
						: linkDetailLine(safe, entry, {reporter: this.#reporter, stdout: this.#stdout}, excerpt);
					lines.push({file, entry, text: linked});
				} else {
					lines.push({file, text});
				}
			}
		}

		if (this.#reporter.results.output?.length) {
			separate();
			lines.push(
				{section: 'worker-output', text: colors.title('Unattributed output · latest run')},
				{section: 'worker-output', text: chalk.dim(attributionHint)},
			);
			if (this.#reporter.results.outputElided > 0) {
				lines.push({section: 'worker-output', text: chalk.dim(`${this.#reporter.results.outputElided} preceding bytes elided. Rerun with redirected output to capture everything.`)});
			}

			const text = Buffer.concat(this.#reporter.results.output.map(chunk => chunk.bytes ?? Buffer.from(chunk.text))).toString();
			for (const line of text.split('\n')) {
				lines.push({section: 'worker-output', workerOutput: true, text: sanitizeStyled(line)});
			}
		}

		for (const {label, testFile, text, heading} of this.#reporter.formatUnattributedOutput({stream: this.#stdout, sanitizeName: sanitize})) {
			separate();
			lines.push({
				section: 'stream-output', label, testFile, text: heading,
			});
			for (const line of text.split('\n')) {
				lines.push({
					section: 'stream-output', label, testFile, text: sanitizeStyled(line),
				});
			}
		}

		return lines;
	}

	summary(width) {
		const indicator = this.#running ? spinnerFrames[this.#frame % spinnerFrames.length] : '✦';
		return formatSummary(this.#reporter.results, {running: this.#running, indicator, width});
	}

	noticeLines(width, height) {
		const notices = [...this.#reporter.notices?.items.values() ?? []];
		const lines = [];
		for (const notice of notices) {
			if (notice === this.#noticeFocus) {
				this.#noticeOffset = lines.length;
			}

			const prefix = formatNotice({
				...notice, source: 'ava', scope: {type: 'session'}, message: '',
			});
			const text = formatNotice(notice, this.#reporter.projectDir).slice(prefix.length).replaceAll('\t', ' ');
			let isFirst = true;
			for (const part of wrapNoticeText(text, Math.max(1, width - 2))) {
				lines.push(linkNoticeLine(`${isFirst ? sanitizeStyled(prefix) : '  '}${sanitizeStyled(part)}`, notice, this.#reporter.projectDir, this.#stdout));
				isFirst = false;
			}

			lines.push('');
		}

		this.#noticeFocus = undefined;
		this.#noticeOffset = Math.max(0, Math.min(this.#noticeOffset, Math.max(0, lines.length - height)));
		return lines.length > 0 ? lines.slice(this.#noticeOffset, this.#noticeOffset + height) : [chalk.dim('No notices')];
	}

	commandLine(width) {
		if (this.#help) {
			return formatHints(helpCommandHints, width);
		}

		if (this.#showNotices) {
			return formatHints(noticeCommandHints, width);
		}

		const quit = this.#running && !this.#watching ? commandHints.inline : commandHints.quit;
		if (this.debugViewVisible) {
			const chrome = this.canOpenChrome ? chromeCommandHints : [];
			const choices = [
				[commandHints.help, commandHints.back, ...chrome, commandHints.continue, commandHints.disconnect, commandHints.scroll, quit],
				[commandHints.helpKey, commandHints.back, ...chrome, commandHints.continue, commandHints.disconnect, commandHints.quitKey],
				compactDebugCommandHints,
			];
			const hints = choices.find(options => options.map(hint => plainHint(hint)).join(' · ').length <= width) ?? choices.at(-1);
			return formatHints(hints, width);
		}

		if (this.#confirmation) {
			return formatHints(confirmationCommandHints, width);
		}

		if (this.#mode) {
			const hints = this.#mode === 'search'
				? (this.#filterLabel ? scopedSearchInputHints : searchInputHints)
				: (this.#input.trim() ? applyFilterCommandHints : clearFilterCommandHints);
			return formatHints(hints, width);
		}

		const watch = this.#watching ? commandHints.stopWatching : commandHints.watch;
		if (this.#showOutput) {
			const endpoint = this.#debugging && this.#debugEndpoint && !this.#debugAttached;
			const choices = [
				[commandHints.help, quit, ...this.#debugging ? [commandHints.disconnect] : [], ...endpoint ? [commandHints.endpoint] : [], commandHints.scroll, commandHints.results, watch],
				[commandHints.helpKey, quit, ...this.#debugging ? [commandHints.disconnect] : [], ...endpoint ? [commandHints.endpoint] : [], commandHints.scroll, commandHints.results, watch],
				[
					commandHints.helpKey,
					commandHints.quitKey,
					...this.#debugging ? [commandHints.disconnectKey] : [],
					...endpoint ? [commandHints.endpointKey] : [],
					commandHints.escapeKey,
					commandHints.scrollKey,
					commandHints.watchKey,
				],
			];
			const hints = choices.find(options => options.map(hint => plainHint(hint)).join(' · ').length <= width) ?? choices.at(-1);
			return formatHints(hints, width);
		}

		const choices = [
			[commandHints.help, quit, watch],
			[commandHints.helpKey, quit, watch],
			compactPrimaryCommandHints,
		];
		const primary = choices.find(hints => hints.map(hint => plainHint(hint)).join(' · ').length <= width) ?? choices.at(-1);
		let viewHints = resultCommandHints;
		if (this.#showMonitor) {
			viewHints = monitorCommandHints;
		} else if (this.#searching) {
			viewHints = this.#filterLabel ? scopedSearchCommandHints : searchCommandHints;
		}

		const hints = [...this.#searching && !this.#showMonitor ? viewHints : primary,
			...this.#debugging ? [commandHints.disconnect] : [],
			...this.#debugging && this.#debugEndpoint && !this.#debugAttached ? [commandHints.endpoint] : [],
			...this.#searching && !this.#showMonitor ? primary : viewHints,
			...this.#showOutput || this.#showMonitor ? [] : [commandHints.output],
			...this.#showMonitor ? [] : [commandHints.copy],
			...this.#showMonitor ? [] : [commandHints.levels],
			...this.#debugging ? [] : [this.#running ? commandHints.runAllNext : commandHints.rerun],
			...this.#reporter.notices?.items.size ? [commandHints.notices] : [],
			...this.#debugging || this.#running ? [] : [commandHints.debug, commandHints.clear]];
		return formatHints(hints, width);
	}

	helpLines(width) {
		const isColumns = width >= 76;
		const gap = 3;
		const columnWidth = isColumns ? Math.floor((width - gap) / 2) : width;
		const section = (title, bindings) => [
			chalk.hex('#E0C7C1').bold(title),
			...bindings.flatMap(([key, label]) => {
				if (columnWidth >= 36 && label.length <= columnWidth - 14) {
					return [`${formatKey(key)}${' '.repeat(14 - key.length)}${label}`];
				}

				const lines = [];
				const available = Math.max(1, columnWidth - 2);
				for (const word of label.split(' ')) {
					const previous = lines.at(-1);
					if (!previous || previous.length + word.length + 1 > available) {
						lines.push(word);
					} else {
						lines[lines.length - 1] += ` ${word}`;
					}
				}

				return [formatKey(key), ...lines.map(line => `  ${line}`)];
			}),
		];
		const navigation = [
			...section('Navigation', helpBindings.navigation),
			'',
			...section('Views', helpBindings.views),
		];
		const controls = [
			...section('Run', [
				['w', this.#watching ? 'Stop watching' : 'Enable watching'],
				['q', this.#running && !this.#watching ? 'Return to inline output' : 'Quit'],
				...helpBindings.rerun,
				['a', this.#running ? 'Queue all tests' : 'Run all tests'],
				...helpBindings.completedRun,
				['d', this.#debugging ? 'Disconnect debugger' : 'Debug selected test or file'],
			]),
			chalk.dim(this.#debugging ? 'Disconnect before rerunning tests' : 'R/f/u/K/d require a finished run'),
			'',
			...section('Filters', helpBindings.filters),
			'',
			chalk.hex('#E0C7C1').bold('Status'),
			...isColumns
				? [
					`${colors.pass('✓ passed')} · ${colors.error('✗ failed')} · ${colors.skip('− skipped')}`,
					`${colors.todo('○ todo')} · ${colors.log('◌ pending')} · ${chalk.dim('~ stale')}`,
					colors.error('⚑ known failure'),
				]
				: [
					colors.pass('✓ passed'),
					colors.error('✗ failed'),
					colors.error('⚑ known failure'),
					colors.skip('− skipped'),
					colors.todo('○ todo'),
					colors.log('◌ pending'),
					chalk.dim('~ stale'),
				],
		];
		if (!isColumns) {
			return [...navigation, '', ...controls];
		}

		return Array.from({length: Math.max(navigation.length, controls.length)}, (_, index) => {
			const left = cliTruncate(navigation[index] ?? '', columnWidth);
			return `${left}${' '.repeat(columnWidth + gap - stripVTControlCharacters(left).length)}${controls[index] ?? ''}`;
		});
	}

	render() {
		if (!this.#isOpen) {
			return;
		}

		this.#frame++;
		const items = this.items();
		const search = this.#searchSaved ? this.searchState() : undefined;
		if (!this.#following && this.#selected === this.#lastSelected && this.#selectedItem) {
			const index = items.findIndex(item => isSameItem(item, this.#selectedItem));
			if (index !== -1) {
				this.#selected = index;
			}
		}

		this.#selected = Math.max(0, Math.min(this.#selected, items.length - 1));
		this.#lastSelected = this.#selected;
		this.#selectedItem = items[this.#selected];
		const lines = [];
		let selectedLine = 0;
		for (const [index, item] of items.entries()) {
			if (index === this.#selected) {
				selectedLine = lines.length;
			}

			const isMatch = !search || isSearchMatch(item, search);
			let text = isMatch ? highlight(item.text, this.#query) : chalk.dim(stripVTControlCharacters(item.text));
			if (item.file && !item.entry) {
				text = fileLink(item.file, text, this.#stdout);
			} else if (item.entry) {
				text = linkDiagnosticLine(text, item.entry, item.file, {reporter: this.#reporter, stdout: this.#stdout});
			}

			lines.push(`${index === this.#selected ? '❯' : ' '} ${text}`);
			const detail = item.entry;
			if (!detail || !this.#expanded.has(detail)) {
				continue;
			}

			const excerpts = new Map();
			const details = this.#reporter.formatResultDetails(item.entry, collectExcerpts(excerpts));
			lines.push('    │');
			const detailLines = details.split('\n');
			for (const [detailIndex, part] of detailLines.entries()) {
				const safe = sanitizeStyled(part);
				const detailText = isMatch ? highlight(safe, this.#query) : chalk.dim(stripVTControlCharacters(safe));
				lines.push(`    │ ${linkDetailLine(detailText, item.entry, {reporter: this.#reporter, stdout: this.#stdout}, excerpts.get(detailIndex))}`);
			}

			lines.push('');
		}

		const width = Math.max(1, (this.#stdout.columns || 80) - 1);
		let footer = this.debugViewVisible ? this.#message : this.#confirmation || this.#message;
		if (!this.debugViewVisible && !this.#confirmation && this.#mode) {
			if (this.#mode === 'search') {
				footer = this.#searchFooter(this.#input, width);
			} else {
				let label = this.#mode === 'file-filter' ? 'File patterns (empty clears): ' : 'Title patterns (empty clears): ';
				if (width < label.length + 8) {
					label = this.#mode === 'file-filter' ? 'File: ' : 'Title: ';
				}

				const value = cliTruncate(this.#input ? sanitize(this.#input) : '(empty)', Math.max(0, width - label.length), {position: 'start'});
				footer = label + (this.#inputTouched && this.#input ? value : chalk.gray(value));
			}
		} else if (!this.debugViewVisible && !this.#showOutput && !this.#confirmation && this.#searching && !unavailableMessages.has(this.#message)) {
			footer = this.#searchFooter(this.#query, width);
		}

		if (footer && footer === this.#message && unavailableMessages.has(footer)) {
			footer = chalk.yellow.bold(`! ${footer}`);
		}

		const noticeCount = this.#reporter.notices?.unreadCount ?? 0;
		const height = this.#bodyHeight(footer, noticeCount);
		this.#offset = Math.max(0, Math.min(this.#offset, Math.max(0, lines.length - height)));
		if (!this.#manualScroll && selectedLine < this.#offset) {
			this.#offset = selectedLine;
		} else if (!this.#manualScroll && selectedLine >= this.#offset + height) {
			this.#offset = selectedLine - height + 1;
		}

		let body;
		if (this.#help) {
			const help = this.helpLines(width);
			this.#helpOffset = Math.max(0, Math.min(this.#helpOffset, Math.max(0, help.length - height)));
			body = help.slice(this.#helpOffset, this.#helpOffset + height);
		} else if (this.debugViewVisible) {
			const endpoint = new URL(this.#debugEndpoint);
			const details = [
				...this.#debugTestTitle === undefined
					? []
					: [
						chalk.hex('#E0C7C1').bold('Selected test'),
						`  ${sanitize(this.#debugTestTitle)}`,
						chalk.dim('  Pauses at the test callback after setup.'),
						'',
					],
				chalk.hex('#E0C7C1').bold('VS Code'),
				...this.#debugPidAttach
					? [`  Run ${chalk.bold('Debug: Attach to Node Process')}`, `  Find and select PID ${chalk.bold(String(this.#debugPid))}`]
					: ['  Use an Attach to Node.js configuration', `  Host: ${chalk.bold(endpoint.hostname)}  Port: ${chalk.bold(endpoint.port)}`],
				...this.#debugClipboardRequested ? [chalk.dim('  PID sent to terminal clipboard (if supported)')] : [],
				'',
				chalk.hex('#E0C7C1').bold('Chrome DevTools'),
				...this.canOpenChrome ? [`  Press ${chalk.bold('o')} to open Chrome`] : [],
				`  ${this.canOpenChrome ? 'Or open' : 'Open'} ${chalk.cyan('chrome://inspect/#devices')}`,
				...endpoint.port === '9229' ? [] : [`  Configure network target ${chalk.bold(endpoint.host)}`],
				`  Under Remote Target, inspect ${chalk.bold(sanitize(this.#debugTitle ?? 'AVA'))}`,
				'',
				chalk.hex('#E0C7C1').bold('JetBrains and other debuggers'),
				...width < 38
					? compactJetBrainsInstructions
					: jetBrainsInstructions,
				`  Host: ${chalk.bold(endpoint.hostname)}`,
				`  Port: ${chalk.bold(endpoint.port)}`,
				'',
				chalk.dim(`If attachment isn't detected, press ${chalk.bold('c')} to continue.`),
				chalk.dim('Resume in the debugger if execution is paused.'),
				chalk.yellow('Waiting for attachment'),
			];
			this.#debugOffset = Math.max(0, Math.min(this.#debugOffset, Math.max(0, details.length - height)));
			body = details.slice(this.#debugOffset, this.#debugOffset + height);
		} else if (this.#showNotices) {
			body = this.noticeLines(width, height);
		} else if (this.#showMonitor) {
			body = this.#monitoring.slice(-height);
		} else if (this.#showOutput) {
			const output = this.outputLines();
			this.#outputOffset = anchoredOutputOffset(this.#previousOutputLines, output, this.#outputOffset);
			this.#outputOffset = Math.max(0, Math.min(this.#outputOffset, Math.max(0, output.length - height)));
			this.#previousOutputLines = output;
			body = output.slice(this.#outputOffset, this.#outputOffset + height).map(line => line.text);
		} else {
			body = lines.length > 0 ? lines.slice(this.#offset, this.#offset + height) : [this.#running ? 'Discovering tests…' : 'No matching results'];
		}

		const glow = chalk.hex('#E0C7C1');
		const pulse = [glow.dim, glow, glow.bold, glow, glow.dim][Math.floor(this.#frame / 2) % 5];
		const watch = this.#debugging ? chalk.yellow.bold('● debugging') : (this.#watching ? `${pulse('●')} ${glow('watching')}` : '');
		const watchWidth = stripVTControlCharacters(watch).length;
		const available = watch ? Math.max(0, width - watchWidth - 1) : width;
		let view = 'Results';
		if (this.#help) {
			view = 'Help';
		} else if (this.debugViewVisible) {
			view = 'Debugger';
		} else if (this.#showNotices) {
			view = 'Notices';
		} else if (this.#showMonitor) {
			view = 'Monitoring';
		} else if (this.#showOutput) {
			view = 'Output';
		}

		const label = `${chalk.bold('AVA')} ${chalk.dim(view)}${this.#filterLabel ? ` ${sanitize(this.#filterLabel)}` : ''}`;
		const left = available ? cliTruncate(label, available) : '';
		const title = watch ? `${left}${' '.repeat(Math.max(0, width - stripVTControlCharacters(left).length - watchWidth))}${watch}` : left;
		const divider = chalk.dim('─'.repeat(width));
		const screen = [
			chalk.hex('#E0C7C1')(title),
			...noticeCount > 0 ? [`${chalk.yellow(figures.warning)} Press ${formatKey('n')} to review ${noticeCount} ${plur('notice', noticeCount)}`] : [],
			divider,
			...body.slice(0, height),
		];
		while (screen.length < height + 2 + Number(noticeCount > 0)) {
			screen.push('');
		}

		screen.push(divider, ...footer ? [footer] : [], this.summary(width), this.commandLine(width));
		const nextLines = screen.map(line => cliTruncate(line, width));
		if (!this.#screenLines || this.#screenWidth !== width || this.#screenHeight !== nextLines.length) {
			this.#stdout.write('\u{1B}[H\u{1B}[2J' + nextLines.join('\r\n'));
		} else {
			const changes = nextLines.flatMap((line, index) => line === this.#screenLines[index]
				? []
				: [`\u{1B}[${index + 1};1H\u{1B}[2K${line}`]).join('');
			if (changes) {
				this.#stdout.write(changes);
			}
		}

		this.#screenLines = nextLines;
		this.#screenWidth = width;
		this.#screenHeight = nextLines.length;
	}

	handleKey(text, key) {
		if (key.ctrl && key.name === 'c') {
			this.#onAction({type: 'interrupt'});
			return;
		}

		if (this.#help) {
			this.#handleHelpKey(text, key);
			return;
		}

		if (this.debugViewVisible) {
			if (this.#handleDebugKey(text, key)) {
				return;
			}
		} else if (text === 'e' && !this.#mode && !this.#confirmation && this.#debugging && this.#debugEndpoint && !this.#debugAttached) {
			this.#showDebugView = true;
			return;
		}

		if (this.#showNotices && !this.debugViewVisible) {
			this.#handleNoticesKey(text, key);
			return;
		}

		if (text === 'n' && !this.#mode && !this.#confirmation && !this.debugViewVisible && this.#reporter.notices?.items.size) {
			this.#openNotices();
			return;
		}

		if (this.#confirmation && !this.debugViewVisible) {
			if (key.name === 'return') {
				this.#onAction({type: 'update-snapshots'});
			}

			this.#confirmation = undefined;
			return;
		}

		if (key.name === 'tab' && this.#filterLabel && !this.#showOutput && (this.#mode === 'search' || this.#searching)) {
			this.#filteredSearch = !this.#filteredSearch;
			this.#searchOverrides.clear();
			this.#refreshSearch();
			return;
		}

		if (this.#mode && !this.debugViewVisible) {
			this.#handleInputKey(text, key);
			return;
		}

		if ((text === 'y' || text === 'Y') && !key.ctrl && !key.meta && !this.#showMonitor && !this.debugViewVisible) {
			const item = this.items()[this.#selected];
			this.#onAction({type: text === 'y' ? 'copy-selection' : 'copy-failures', file: item?.file, entry: item?.entry});
			return;
		}

		if (key.name === 'escape' && (this.#showMonitor || this.#showOutput)) {
			if (this.#showMonitor) {
				this.#showMonitor = false;
			} else {
				this.#showOutput = false;
			}

			return;
		}

		if (this.#showOutput && scrollKeys.has(key.name)) {
			const step = pageKeys.has(key.name) ? Math.max(1, (this.#stdout.rows || 24) - 4) : 1;
			this.#outputOffset += (key.name === 'pageup' || key.name === 'up' ? -1 : 1) * step;
			return;
		}

		if (this.#showOutput && (text === '/' || resultJumpKeys.has(text)
			|| outputIgnoredKeys.has(key.name)
			|| (key.ctrl && halfPageKeys.has(key.name)))) {
			return;
		}

		if (this.#searching && !this.#showOutput && !this.#showMonitor && key.ctrl && key.name === 'u') {
			this.#mode = 'search';
			this.#input = '';
			this.#query = '';
			this.#inputTouched = true;
			this.#searchOverrides.clear();
			this.#refreshSearch();
			return;
		}

		if (this.#searching && verticalKeys.has(key.name)) {
			this.#following = false;
			this.searchMove(key.name === 'up' ? -1 : 1);
			return;
		}

		if (this.#searching && !this.#showMonitor && resultJumpKeys.has(text)) {
			this.#following = false;
			const isFailuresOnly = text === '[' || text === ']';
			this.searchMove(text === '{' || text === '[' ? -1 : 1,
				item => !isFailuresOnly || item.entry?.type === 'test-failed');
			return;
		}

		if (pageKeys.has(key.name)) {
			this.#manualScroll = true;
			this.#offset += (key.name === 'pagedown' ? 1 : -1) * Math.max(1, (this.#stdout.rows || 24) - 4);
			return;
		}

		this.#manualScroll = false;
		if (!this.#showOutput && !this.#showMonitor && !this.debugViewVisible && treeLevelKeys.has(text)) {
			this.#following = false;
			this.#setTreeLevel(text === '3' ? 2 : Number(text));
			return;
		}

		switch (text) {
			case '?': {
				this.#help = !this.#help;
				this.#helpOffset = 0;

				break;
			}

			case 'o': {
				this.#showOutput = !this.#showOutput;
				if (this.#showOutput) {
					this.#showMonitor = false;
					this.#previousOutputLines = undefined;
					const item = this.items()[this.#selected];
					this.#outputOffset = Math.max(0, this.outputLines().findIndex(line => line.file === item?.file
						&& (!item.entry || line.entry === item.entry)));
				}

				break;
			}

			case 's': {
				this.#showMonitor = !this.#showMonitor;
				if (this.#showMonitor) {
					this.#showOutput = false;
				}

				break;
			}

			default: {if (key.name === 'escape') {
				this.#endSearch();
				this.#help = false;
				this.#following = true;
			} else if (filterKeys.has(text)) {
				if (text !== '/' && this.#searchSaved) {
					this.#endSearch();
				}

				this.#mode = {'/': 'search', p: 'file-filter', t: 'title-filter'}[text];
				this.#input = this.#mode === 'search' ? this.#query : this.#filterInputs[this.#mode];
				this.#inputTouched = false;
				if (this.#mode === 'search' && !this.#searchSaved) {
					this.#closeAutoExpanded();
					this.#searchSaved = {
						collapsed: new Set(this.#collapsed), expanded: new Set(this.#expanded),
					};
					this.#following = false;
					this.#refreshSearch();
				}
			} else if (verticalKeys.has(key.name)) {
				this.#selected += key.name === 'up' ? -1 : 1;
			} else if (boundaryKeys.has(key.name)) {
				this.#selected = key.name === 'home' ? 0 : this.items().length - 1;
			} else if (key.name === 'left') {
				this.#toggle(this.items()[this.#selected], 'close');
			} else if (key.name === 'right') {
				this.#toggle(this.items()[this.#selected], 'open');
			} else if (text === '[' || text === ']') {
				this.#moveTo(item => item.failed, text === '[' ? -1 : 1);
			} else if (text === '{' || text === '}') {
				this.#moveTo(item => item.entry && testTypes.has(item.entry.type), text === '{' ? -1 : 1);
			} else if (key.name === 'return' || key.name === 'space') {
				this.#toggle(this.items()[this.#selected]);
			} else if (key.ctrl && halfPageKeys.has(key.name)) {
				this.#selected += (key.name === 'u' ? -1 : 1) * Math.max(1, Math.floor((this.#stdout.rows || 24) / 2));
			} else if (Object.hasOwn(commands, text)) {
				const type = commands[text];
				if (type === 'debug' && this.#debugging) {
					this.#onAction({type});
				} else if (this.#running && messageWhileRunning(type)) {
					this.#message = messageWhileRunning(type);
				} else if (type === 'update-snapshots') {
					const scope = chalk.cyan.bold(sanitize(this.#filterLabel || 'all tests'));
					this.#confirmation = `${chalk.yellow.bold('Update snapshots')} for ${scope}? ${formatKey('Enter')} confirm ${chalk.dim('· any other key cancel')}`;
				} else {
					const item = this.items()[this.#selected];
					if (type === 'rerun-selection' && item?.entry && !testTypes.has(item.entry.type)) {
						this.#message = 'Select a test or its file to rerun';
						return;
					}

					if (type === 'debug' && item?.entry && testTypes.has(item.entry.type) && (item.entry.skip || item.entry.todo)) {
						this.#message = 'Skipped and todo tests cannot be debugged';
						return;
					}

					const selectedTest = item?.entry && testTypes.has(item.entry.type);
					this.#onAction({type, file: item?.file, title: selectedTest && selectionActions.has(type) ? item.entry.title : undefined});
				}
			}
			}
		}

		if (navigationKeys.has(key.name) || resultJumpKeys.has(text)) {
			this.#following = false;
		}
	}
}
