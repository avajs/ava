import os from 'node:os';
import path from 'node:path';
import {moveCursor} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {stripVTControlCharacters} from 'node:util';

import cliTruncate from 'cli-truncate';
import figures from 'figures';
import indentString from 'indent-string';
import plur from 'plur';
import prettyMs from 'pretty-ms';
import StackUtils from 'stack-utils';

import {chalk} from '../chalk.js';
import codeExcerpt from '../code-excerpt.js';
import isCi from '../is-ci.js';

import beautifyStack from './beautify-stack.js';
import colors from './colors.js';
import {fileLink, linkStackLine, safePath} from './file-link.js';
import formatOutput, {formatWorkerOutput} from './format-output.js';
import formatSerializedError from './format-serialized-error.js';
import improperUsageMessage from './improper-usage-messages.js';
import {formatNotice} from './notices.js';
import prefixTitle from './prefix-title.js';
import ResultModel, {diagnosticTypes} from './result-model.js';
import formatSummary, {spinnerFrames} from './summary.js';

const nodeInternals = StackUtils.nodeInternals();
const visibleFileResultTypes = new Set(['test-passed', 'test-failed', 'hook-failed', 'hook-finished', 'hook-pending', 'pending', 'selected-test']);
const failureIndexSections = [['Failed tests', true], ['Other failures', false]];

const formatLine = (string, requiresIndent = false) =>
	(string ? (requiresIndent ? indentString(string, 2) : string) : '') + os.EOL;

const formatStreamText = text => text.replace(/\r?\n$/u, '').split('\n').map(line => colors.log(line)).join('\n');

const plainStack = lines => lines.map(line => stripVTControlCharacters(line).replace(/^[>›]\s*/u, '')).join('\n');

const sanitizeProgress = value => [...stripVTControlCharacters(String(value))].map(character => {
	const code = character.codePointAt(0);
	return code < 32 || (code >= 127 && code <= 159) ? ' ' : character;
}).join('');

function isVisibleFileResult(event, verbose) {
	const isHook = event.type === 'hook-finished' || event.type === 'hook-pending';
	const isPending = event.type === 'pending' || event.type === 'hook-pending';
	return !event.stale && visibleFileResultTypes.has(event.type)
		&& ((verbose && !isPending) || event.type === 'test-failed' || event.type === 'hook-failed'
			|| event.knownFailing || (event.logs?.length && !isHook) || event.output?.length);
}

function retainedFileState(result) {
	return result.stale ? ' ~ stale' : (result.finished && result.entries.some(entry => entry.stale) ? ' ~ partial' : '');
}

function withCorkedOutput(stream, render) {
	stream.cork();
	try {
		render();
	} finally {
		stream.uncork();
	}
}

export default class Reporter {
	#projectDir;
	#extensions;
	#reportOutput;
	#activeReportOutput;
	#workerOutput;
	#activeWorkerOutput;
	#watching;
	#serial;
	#verbose;
	#debug;
	#plainOutput;
	#failureMarker;
	#durationThreshold;
	#results;
	#removePreviousListener;
	#prefixTitle;
	#filesWithMissingAvaImports;
	#failFastEnabled;
	#matching;
	#emptyParallelRun;
	#selectionInsights;
	#stats;
	#renderedFiles;
	#progressQueue;
	#progressCurrent;
	#progressFrame;
	#progressVisible;
	#progressRows;
	#progressHint;
	#progressTimer;
	#interactive;
	#canInteract = false;
	#notices;
	#outputPending = false;
	#retainResults = false;
	#lastLineIsEmpty = true;
	#lastOutputWasNotice = false;

	constructor({
		extensions,
		reportOutput,
		workerOutput,
		projectDir,
		serial = false,
		watching,
		durationThreshold,
		verbose = false,
		debug = false,
		notices,
		initialOutputWasNotice = false,
		ci = isCi,
	}) {
		this.#notices = notices;
		this.#lastLineIsEmpty = !initialOutputWasNotice;
		this.#lastOutputWasNotice = initialOutputWasNotice;
		this.#projectDir = projectDir;
		this.#extensions = extensions;
		this.#reportOutput = reportOutput;
		this.#activeReportOutput = reportOutput;
		this.#workerOutput = workerOutput;
		this.#activeWorkerOutput = workerOutput;
		this.#watching = watching;
		this.#serial = serial;
		this.#verbose = verbose;
		this.#debug = Boolean(debug);
		this.#plainOutput = ci || !reportOutput.isTTY;
		this.#failureMarker = this.#plainOutput ? 'FAIL' : figures.cross;
		this.#durationThreshold = durationThreshold ?? 100;
		this.#results = new ResultModel({includeQuietHooks: verbose});

		this.reset();
	}

	get projectDir() {
		return this.#projectDir;
	}

	get results() {
		return this.#results;
	}

	get watching() {
		return this.#watching;
	}

	set watching(watching) {
		this.#watching = watching;
	}

	relativeFile(file) {
		if (file.startsWith('file://')) {
			file = fileURLToPath(file);
		}

		return path.relative(this.#projectDir, file);
	}

	filePath(file, style = value => value, location) {
		const label = style(safePath(this.relativeFile(file)));
		return fileLink(file, label, this.#reportOutput, location);
	}

	reset() {
		this.#removePreviousListener?.();
		this.#prefixTitle = (testFile, title) => title;
		this.#filesWithMissingAvaImports = new Set();
		this.#failFastEnabled = false;
		this.#matching = false;
		this.#removePreviousListener = null;
		this.#stats = null;
	}

	startRun(plan) {
		if (plan.bailWithoutReporting) {
			return;
		}

		if (this.#interactive) {
			this.#interactive.setRunStatus(plan.status);
		}

		this.reset();

		this.#failFastEnabled = plan.failFastEnabled;
		this.#matching = plan.matching;
		this.#emptyParallelRun = plan.status.emptyParallelRun;
		this.#selectionInsights = plan.status.selectionInsights;
		this.results.startRun({retain: this.#retainResults || (this.watching && !plan.firstRun), matching: plan.matching});
		this.#interactive?.resetRun();
		this.#renderedFiles = new Set();
		this.#progressQueue = [];
		this.#progressCurrent = undefined;
		this.#progressFrame = 0;
		this.#progressVisible = false;
		this.#progressRows = 0;
		this.#outputPending = false;

		if (this.watching || plan.files.length > 1) {
			this.#prefixTitle = (testFile, title) => prefixTitle(this.#extensions, plan.filePathPrefix, testFile, title);
		}

		this.#removePreviousListener = plan.status.on('stateChange', ({data: evt}) => {
			this.consumeStateChange(evt);
		});

		if (this.watching && !plan.firstRun) {
			this.writeText(chalk.gray.dim('\u{2500}'.repeat((this.#activeReportOutput.columns || 80))) + os.EOL);
		}

		this.writeLine();
		this.startProgress();
	}

	startProgress() {
		if (this.#progressTimer || !this.#activeReportOutput.isTTY || typeof this.#activeReportOutput.clearLine !== 'function' || typeof this.#activeReportOutput.cursorTo !== 'function') {
			return;
		}

		this.#progressTimer = setInterval(() => this.renderProgress(), 100);
		this.#progressTimer.unref();
	}

	stopProgress() {
		clearInterval(this.#progressTimer);
		this.#progressTimer = undefined;
		this.clearProgress();
	}

	attachInteractive(interactive, captureWorkerOutput) {
		this.stopProgress();
		this.ensureEmptyLine();
		this.#interactive = interactive;
		const capture = (stream, write) => ({
			isTTY: false,
			get columns() {
				return stream.columns;
			},
			cork() {},
			uncork() {},
			write,
		});
		this.#activeReportOutput = capture(this.#reportOutput, () => true);
		if (this.#workerOutput?.isTTY) {
			this.#activeWorkerOutput = capture(this.#workerOutput, captureWorkerOutput);
		}
	}

	detachInteractive() {
		this.#interactive = undefined;
		this.#activeReportOutput = this.#reportOutput;
		this.#activeWorkerOutput = this.#workerOutput;
	}

	writeRestoredWorkerOutput(output) {
		this.#workerOutput.write(output);
	}

	setCanInteract(canInteract) {
		this.#canInteract = canInteract;
	}

	setRetainResults(retainResults) {
		this.#retainResults = retainResults;
	}

	writeRestoredOutput(lines) {
		this.writeText([...lines, ''].join('\n'));
		this.#lastLineIsEmpty = lines.length === 0 || lines.at(-1) === '';
	}

	writeRestoredSummary({running = false} = {}) {
		// A run that selected no files has no stats, but its summary explains why.
		this.writeSummary({running: running || !this.#selectionInsights || (!this.#stats && this.#selectionInsights.selectionCount > 0)});
		if (!running) {
			this.writeNotices();
		}
	}

	get notices() {
		return this.#notices;
	}

	consumeStateChange(event) {
		withCorkedOutput(this.#activeReportOutput, () => this.renderStateChange(event));
	}

	renderStateChange(event) { // eslint-disable-line complexity
		this.clearProgress();
		this.results.observe(event);
		this.#interactive?.observe(event);
		const fileStats = this.#stats && event.testFile ? this.#stats.byFile.get(event.testFile) : null;

		switch (event.type) { // eslint-disable-line default-case
			case 'hook-failed': {
				this.recordResult(event);
				break;
			}

			case 'stats': {
				this.#stats = event.stats;
				break;
			}

			case 'test-failed': {
				this.recordResult(event);
				break;
			}

			case 'test-passed': {
				this.recordResult(event);
				break;
			}

			case 'timeout': {
				this.writeLine(colors.error(`\n${this.#failureMarker} Timed out while running tests`));
				this.writeLine('');
				this.writeRunningTestsAndHooks(event);
				break;
			}

			case 'interrupt': {
				this.writeLine(colors.error(`\n${this.#failureMarker} Exiting due to SIGINT`));
				this.writeLine('');
				this.writePendingTests(event);
				break;
			}

			case 'internal-error': {
				this.writeLine(colors.error(`${this.#failureMarker} ${this.formatDiagnosticMessage(event)}`));

				this.writeSerializedError(event.err);
				this.writeLine();

				break;
			}

			case 'line-number-selection-error': {
				this.writeLine(colors.information(`${figures.warning} ${this.formatDiagnosticMessage(event)}`));
				this.writeLine();
				this.writeSerializedError(event.err);
				break;
			}

			case 'missing-ava-import': {
				this.#filesWithMissingAvaImports.add(event.testFile);

				this.writeLine(colors.error(`${this.#failureMarker} ${this.formatDiagnosticMessage(event)}`));
				break;
			}

			case 'process-exit': {
				this.writeLine(colors.error(`${this.#failureMarker} ${this.formatDiagnosticMessage(event)}`));

				this.writeLine();
				this.writeLine(colors.errorStack(event.stack));
				this.writeLine();

				break;
			}

			case 'hook-finished': {
				if (!this.#verbose && event.logs.length > 0) {
					this.writeLine(`  ${this.#prefixTitle(event.testFile, event.title)}`);
					this.writeLogs(event);
				}

				break;
			}

			case 'selected-test': {
				if ((event.skip || event.todo) && this.#verbose) {
					this.recordResult(event);
				}

				break;
			}

			case 'shared-worker-error': {
				this.ensureEmptyLine();
				this.writeLine(colors.error(`${this.#failureMarker} ${this.formatDiagnosticMessage(event)}`));
				this.writeLine();
				this.writeSerializedError(event.err);

				break;
			}

			case 'uncaught-exception': {
				this.ensureEmptyLine();
				this.writeLine(colors.title(this.formatDiagnosticMessage(event)));
				this.writeLine();
				this.writeSerializedError(event.err);

				break;
			}

			case 'unhandled-rejection': {
				this.ensureEmptyLine();
				this.writeLine(colors.title(this.formatDiagnosticMessage(event)));
				this.writeLine();
				this.writeSerializedError(event.err);

				break;
			}

			case 'worker-failed': {
				this.writeFileResults(event.testFile);
				if (!this.#filesWithMissingAvaImports.has(event.testFile)) {
					this.writeLine(colors.error(`${this.#failureMarker} ${this.formatDiagnosticMessage(event)}`));
					if (event.err) {
						this.writeLine();
						this.writeSerializedError(event.err);
					}
				}

				break;
			}

			case 'worker-finished': {
				this.writeFileResults(event.testFile);
				if (!event.forcedExit && !this.#filesWithMissingAvaImports.has(event.testFile)) {
					if (fileStats.declaredTests === 0) {
						this.writeLine(colors.error(`${this.#failureMarker} No tests found in ${this.filePath(event.testFile)}`));
					} else if (fileStats.selectingLines && fileStats.selectedTests === 0) {
						this.writeLine(colors.error(`${this.#failureMarker} Line numbers for ${this.filePath(event.testFile)} did not match any tests`));
					} else if (!this.#failFastEnabled && fileStats.remainingTests > 0) {
						this.writeLine(colors.error(`${this.#failureMarker} ${fileStats.remainingTests} ${plur('test', fileStats.remainingTests)} remaining in ${this.filePath(event.testFile)}`));
					}
				}

				break;
			}

			case 'worker-stderr':
			case 'worker-stdout': {
				if (this.#debug || this.#interactive?.debugging) {
					this.#activeWorkerOutput.write(event.chunk);
					break;
				}

				this.#outputPending = true;

				break;
			}
		}
	}

	clearProgress() {
		if (!this.#progressVisible) {
			return;
		}

		this.#activeReportOutput.clearLine(0);
		this.#activeReportOutput.cursorTo(0);
		if (this.#progressRows === 2) {
			moveCursor(this.#activeReportOutput, 0, 1);
			this.#activeReportOutput.clearLine(0);
			this.#activeReportOutput.cursorTo(0);
			moveCursor(this.#activeReportOutput, 0, -1);
		}

		this.#progressVisible = false;
		this.#progressRows = 0;
	}

	renderProgress() {
		this.#progressCurrent = this.#progressQueue.shift() ?? this.#progressCurrent;
		const event = this.#progressCurrent;
		const message = event
			? this.formatResultTitle({
				...event,
				testFile: sanitizeProgress(event.testFile),
				title: sanitizeProgress(event.title ?? event.type),
			}, true)
			: 'Running tests';
		const width = Math.max(1, (this.#activeReportOutput.columns || 80) - 1);
		const progress = cliTruncate(`${spinnerFrames[this.#progressFrame++ % spinnerFrames.length]} ${message}`, width);
		const hint = this.#canInteract ? cliTruncate(`Press ${colors.key('i')} for interactive mode`, width) : undefined;
		const rows = hint ? 2 : 1;
		if (this.#progressVisible && (this.#progressRows !== rows || this.#progressHint !== hint)) {
			this.clearProgress();
		}

		if (this.#progressVisible) {
			this.#activeReportOutput.clearLine(0);
			this.#activeReportOutput.cursorTo(0);
			this.#activeReportOutput.write(progress);
		} else {
			this.ensureEmptyLine();
			this.#activeReportOutput.write(hint ? `${progress}\r\n${hint}` : progress);
			if (hint) {
				moveCursor(this.#activeReportOutput, 0, -1);
				this.#activeReportOutput.cursorTo(0);
			}
		}

		this.#progressVisible = true;
		this.#progressRows = rows;
		this.#progressHint = hint;
	}

	recordResult(event) {
		if (this.#progressTimer && event.type !== 'selected-test' && this.#progressQueue.length < 100) {
			this.#progressQueue.push(event);
		}
	}

	* formatFileResults(file, {all = false, stream = this.#reportOutput, name = safePath(this.relativeFile(file))} = {}) {
		const result = this.results.files.get(file);
		if (!result) {
			return;
		}

		const entries = all
			? result.entries
			: result.entries.filter(event => isVisibleFileResult(event, this.#verbose));
		if (!all && entries.length === 0) {
			return;
		}

		const state = all ? retainedFileState(result) : '';
		yield {file, text: `${colors.title('File:')} ${fileLink(file, colors.file(name), stream)}${chalk.dim(state)}`};
		for (const entry of entries) {
			const event = !all && entry.type === 'hook-finished' && !this.#verbose ? {...entry, logs: []} : entry;
			const locations = new Map();
			const lines = this.formatResultLines(event, false, all
				? ({source, excerpts = []}) => {
					for (const excerpt of excerpts) {
						locations.set(excerpt.index, {...excerpt, source});
					}
				}
				: undefined);
			for (const [index, text] of lines.entries()) {
				const stale = all && index === 0 && (result.stale || entry.stale) ? chalk.dim(' ~ stale') : '';
				yield {
					file, entry, index, text: text + stale, excerpt: locations.get(index),
				};
			}
		}
	}

	* formatUnattributedOutput({stream = this.#reportOutput, sanitizeName = safePath} = {}) {
		for (const {label, testFile, text} of formatOutput(this.results.unattributedOutput)) {
			const name = sanitizeName(this.relativeFile(testFile));
			const heading = colors.title(`Unattributed output: ${label} (${fileLink(testFile, name, stream)})`);
			yield {
				label, testFile, text: formatStreamText(text), heading,
			};
		}
	}

	writeFileResults(file) {
		if (this.#renderedFiles.has(file)) {
			return;
		}

		this.#renderedFiles.add(file);
		let isFirst = true;
		for (const {text} of this.formatFileResults(file)) {
			if (isFirst) {
				this.ensureEmptyLine();
				isFirst = false;
			}

			this.writeLine(text);
		}
	}

	writePendingTests(evt) {
		for (const [file, testsInFile] of evt.pendingTests) {
			if (testsInFile.size === 0) {
				this.writeLine(`Failed to exit when running ${this.filePath(file)}\n`);
				continue;
			}

			this.writeLine(`${testsInFile.size} tests were pending in ${this.filePath(file)}\n`);
			const testTitleToLogs = evt.pendingTestsLogs.get(file);
			for (const title of testsInFile) {
				const logs = testTitleToLogs?.get(title);
				this.writeLine(`${this.#plainOutput ? 'PENDING' : figures.circleDotted} ${this.#prefixTitle(file, title)}`);
				this.writeLogs({logs});
			}

			this.writeLine('');
		}
	}

	writeRunningTestsAndHooks(event) {
		for (const [file, tests] of event.runningTests) {
			const hooks = event.runningHooks.get(file);
			if (tests.size === 0 && !hooks?.size) {
				this.writeLine(`No tests or hooks were running in ${this.filePath(file)}\n`);
				continue;
			}

			this.writeLine(`Running in ${this.filePath(file)}:`);
			for (const title of tests) {
				this.writeLine(`${this.#plainOutput ? 'PENDING' : figures.circleDotted} ${this.#prefixTitle(file, title)}`);
				this.writeLogs({logs: event.pendingTestsLogs.get(file)?.get(title)});
			}

			for (const title of hooks?.values() ?? []) {
				this.writeLine(`${this.#plainOutput ? 'PENDING HOOK' : `${figures.circleDotted} hook:`} ${this.#prefixTitle(file, title)}`);
			}

			this.writeLine('');
		}
	}

	writeInterruptedTests(status) {
		this.results.observe({type: 'interrupt', pendingTestsLogs: status.pendingTestsLogs});
		this.writeLine();
		this.writePendingTests(status);
	}

	writeText(string) {
		this.#activeReportOutput.write(string);
		this.#lastLineIsEmpty = false;
		this.#lastOutputWasNotice = false;
	}

	writeNotice(notice) {
		withCorkedOutput(this.#activeReportOutput, () => {
			this.clearProgress();
			if (!this.#lastOutputWasNotice) {
				this.ensureEmptyLine();
				this.writeLine(colors.title('Notices'));
			}

			this.writeLine(formatNotice(notice, this.projectDir, this.#reportOutput));
			this.#lastOutputWasNotice = true;
		});
	}

	writeLine(string, requiresIndent = false) {
		this.#activeReportOutput.write(formatLine(string, requiresIndent));
		this.#lastLineIsEmpty = !string || string.endsWith('\n');
		this.#lastOutputWasNotice = false;
	}

	ensureEmptyLine() {
		if (!this.#lastLineIsEmpty) {
			this.writeLine();
		}
	}

	writeSerializedError(error, writeLine = this.writeLine.bind(this), testFile, onComponent = () => {}) { // eslint-disable-line complexity
		if (error.type === 'aggregate') {
			for (const error_ of error.errors) {
				this.writeSerializedError(error_, writeLine, testFile, onComponent);
			}

			return;
		}

		if (error.type === 'unknown') {
			onComponent({heading: 'Error', text: error.formattedError});
			writeLine(error.formattedError);
			writeLine();
			return;
		}

		if (error.type === 'native' && error.name === 'TSError' && error.originalError.diagnosticText) {
			onComponent({heading: 'Error', text: error.originalError.diagnosticText});
			writeLine(colors.errorStack(error.originalError.diagnosticText));
			writeLine();
			return;
		}

		const hasSource = Boolean(error.source);
		const excerpts = [];
		const excerpt = hasSource
			? codeExcerpt(error.source, {
				maxWidth: (this.#activeReportOutput.columns || 80) - 5,
				formatLine: (text, line) => {
					excerpts.push({text, line});
					return fileLink(error.source.file, text, this.#reportOutput, {line, column: 1});
				},
			})
			: null;

		let summary = '';
		let shouldPrintStack = true;
		if (error.type === 'native') {
			const lines = error.stack.split('\n');

			// SyntaxError stacks may begin with the offending code. Write all stack
			// lines up to and including one that begins with SyntaxError.
			if (error.name === 'SyntaxError') {
				for (const line of lines) {
					summary += line + '\n';
					if (line.startsWith('SyntaxError')) {
						break;
					}
				}

				shouldPrintStack = summary === '';
			} else {
				// Handle multi-line error messages.
				for (let index = 0; index < lines.length; index++) {
					if (/^\s+at/.test(lines[index])) {
						break;
					}

					const next = index + 1;
					const isEnd = next === lines.length || /^\s+at/.test(lines[next]);
					summary += isEnd ? lines[index] : lines[index] + '\n';
				}
			}

			if (summary !== '') {
				onComponent({heading: 'Error', text: summary.trim()});
				writeLine(summary.trim());
				writeLine();
			}

			// The summary is all there is to say about this error, the stack would only point to AVA's internals.
			if (error.originalError?.cause?.code === 'ERR_WORKER_INVALID_EXEC_ARGV') {
				return;
			}
		} else if (error.type === 'ava') {
			const {formattedDetails, improperUsage, message} = error;

			const result = formatSerializedError(formattedDetails, message);
			const heading = error.assertion ? 'Assertion failed' : 'Error';
			if (result.printMessage) {
				onComponent({heading, assertion: error.assertion, text: message});
				writeLine(message);
				writeLine();
			} else if (error.assertion) {
				onComponent({heading, assertion: error.assertion, text: ''});
			}

			if (result.formatted) {
				for (const {label, formatted} of formattedDetails) {
					const cleanLabel = stripVTControlCharacters(label);
					const isDiff = /^Difference\b/u.test(cleanLabel);
					onComponent({
						heading: isDiff ? 'Difference' : label,
						description: isDiff ? cleanLabel.slice('Difference'.length).replace(/:$/u, '').trim() : '',
						text: formatted,
						language: isDiff ? 'diff' : 'text',
					});
				}

				writeLine(result.formatted);
				writeLine();
			}

			const usageMessage = improperUsageMessage(improperUsage);
			if (usageMessage) {
				onComponent({heading: 'Improper usage', text: usageMessage});
				writeLine(usageMessage);
				writeLine();
			}
		}

		if (hasSource) {
			const filename = this.relativeFile(error.source.file);
			const sourceLines = [];
			const writeSource = line => {
				sourceLines.push(line);
				writeLine(line);
			};

			writeLine(colors.title('Source'));
			if (excerpt) {
				if (!testFile || filename !== this.relativeFile(testFile)) {
					writeSource(this.filePath(error.source.file, colors.errorSource, error.source));
				}

				writeSource(excerpt);
			} else {
				const label = colors.errorSource(`${safePath(filename)}:${error.source.line}`);
				writeSource(fileLink(error.source.file, label, this.#reportOutput, error.source));
			}

			onComponent({
				heading: 'Source', text: sourceLines.join('\n'), source: error.source, excerpts,
			});
			writeLine();
		}

		if (!shouldPrintStack) {
			return;
		}

		let {stack} = error;
		if (!hasSource && summary && stack.startsWith(`${summary}\n`)) {
			stack = stack.slice(summary.length + 1);
		}

		const formattedStack = this.formatErrorStack(stack, hasSource, excerpt ? error.source : undefined);
		if (formattedStack.length === 0) {
			return;
		}

		writeLine(colors.title('Stack'));
		writeLine(formattedStack.join('\n'));
		onComponent({heading: 'Stack', text: plainStack(formattedStack), stack});
		writeLine();
	}

	formatErrorStack(stack, hasSource, excerptSource) {
		if (stack === '') {
			return [];
		}

		if (!hasSource) {
			return stack.split('\n').map(line => colors.errorStack(linkStackLine(line, this.#reportOutput, stack)));
		}

		const lines = beautifyStack(stack);
		if (excerptSource) {
			const file = excerptSource.file.startsWith('file://') ? fileURLToPath(excerptSource.file) : excerptSource.file;
			if (lines[0]?.includes(`${excerptSource.file}:${excerptSource.line}:`) || lines[0]?.includes(`${file}:${excerptSource.line}:`)) {
				lines.shift();
			}

			if (lines.every(line => /^async Promise\.(?:all|allSettled|race|any) \(index \d+\)$/.test(line))) {
				return [];
			}
		}

		return lines.map(line => { // eslint-disable-line arrow-body-style
			return nodeInternals.some(internal => internal.test(line))
				? colors.errorStackInternal(`${figures.pointerSmall} ${line}`)
				: colors.errorStack(`${figures.pointerSmall} ${linkStackLine(line, this.#reportOutput, stack)}`);
		});
	}

	writeLogs(event, surroundLines, writeLine = this.writeLine.bind(this)) {
		if (event.logs?.length > 0) {
			if (surroundLines) {
				writeLine();
			}

			for (const log of event.logs) {
				writeLine(formatStreamText(log));
			}

			if (surroundLines) {
				writeLine();
			}

			return true;
		}

		return false;
	}

	formatResultDetails(event, onComponent) {
		const chunks = [];
		const writeLine = (string, requiresIndent) => {
			if (string) {
				chunks.push(formatLine(string, requiresIndent));
			} else if (chunks.length > 0 && chunks.at(-1) !== os.EOL) {
				chunks.push(os.EOL);
			}
		};

		if (event.logs?.length) {
			writeLine(colors.title('Logs'));
		}

		this.writeLogs(event, false, writeLine);
		for (const {label, text} of formatOutput(event.output ?? [])) {
			writeLine();
			writeLine(colors.title(`Output: ${label}`));
			writeLine(formatStreamText(text));
		}

		if (event.err) {
			writeLine();
			const heading = event.err.type === 'ava' && event.err.assertion
				? `Assertion failed: ${event.err.assertion}`
				: 'Error';
			writeLine(colors.title(heading));
			const error = event.err.source || !event.declarationSource ? event.err : {...event.err, source: event.declarationSource};
			this.writeSerializedError(error, writeLine, event.testFile, onComponent && (component => {
				if (!component.excerpts) {
					onComponent(component);
					return;
				}

				// Source components arrive after the excerpt's trailing newline.
				const offset = chunks.join('').split(/\r?\n/u).length - component.excerpts.length - 1;
				onComponent({...component, excerpts: component.excerpts.map((excerpt, index) => ({...excerpt, index: offset + index}))});
			}));
		} else if (event.stack) {
			writeLine();
			writeLine(colors.title('Stack'));
			writeLine(this.formatErrorStack(event.stack, true).join('\n'));
		}

		return chunks.join('').trimEnd();
	}

	formatResultComponents(event) {
		const components = event.logs?.length ? [{heading: 'Logs', text: event.logs.join('\n')}] : [];

		for (const {label, text} of formatOutput(event.output ?? [])) {
			components.push({heading: `Output: ${label}`, text});
		}

		const diagnostic = this.formatDiagnosticMessage(event);
		if (diagnostic) {
			components.push({heading: 'Diagnostic', text: diagnostic});
		}

		if (event.err) {
			const error = event.err.source || !event.declarationSource ? event.err : {...event.err, source: event.declarationSource};
			this.writeSerializedError(error, () => {}, event.testFile, component => {
				components.push(component);
			});
		} else if (event.stack) {
			components.push({heading: 'Stack', text: plainStack(this.formatErrorStack(event.stack, true)), stack: event.stack});
		}

		return components;
	}

	formatDiagnosticMessage(event) {
		switch (event.type) {
			case 'internal-error': {
				return event.testFile ? `Internal error when running ${this.filePath(event.testFile)}` : 'Internal error';
			}

			case 'line-number-selection-error': {
				return `Could not parse ${this.filePath(event.testFile)} for line number selection`;
			}

			case 'missing-ava-import': {
				return `No tests found in ${this.filePath(event.testFile)}, make sure to import "ava" at the top of your test file`;
			}

			case 'process-exit': {
				return `Exiting due to process.exit() when running ${this.filePath(event.testFile)}`;
			}

			case 'shared-worker-error': {
				return 'Error in shared worker';
			}

			case 'uncaught-exception': {
				return `Uncaught exception in ${this.filePath(event.testFile)}`;
			}

			case 'unhandled-rejection': {
				return `Unhandled rejection in ${this.filePath(event.testFile)}`;
			}

			case 'worker-failed': {
				if (event.err) {
					return `${this.filePath(event.testFile)} exited due to an error:`;
				}

				return event.nonZeroExitCode
					? `${this.filePath(event.testFile)} exited with a non-zero exit code: ${event.nonZeroExitCode}`
					: `${this.filePath(event.testFile)} exited due to ${event.signal}`;
			}

			default: {
				return undefined;
			}
		}
	}

	formatResultTitle(event, shouldPrefixFile = false) { // eslint-disable-line complexity
		const diagnostic = this.formatDiagnosticMessage(event);
		if (diagnostic) {
			return event.type === 'line-number-selection-error'
				? colors.information(`${figures.warning} ${diagnostic}`)
				: colors.error(`${this.#plainOutput ? 'FAIL' : '✗'} ${diagnostic}`);
		}

		if (event.type === 'hook-finished') {
			const title = shouldPrefixFile ? this.#prefixTitle(event.testFile, event.title) : event.title;
			return `${colors.pass(this.#plainOutput ? 'PASS' : '✓')} ${title}`;
		}

		if (event.type === 'hook-pending') {
			const title = shouldPrefixFile ? this.#prefixTitle(event.testFile, event.title) : event.title;
			return `${colors.log(this.#plainOutput ? 'PENDING' : '◌')} ${title}`;
		}

		let prefix;
		let suffix;
		if (event.type === 'hook-failed' || event.type === 'test-failed') {
			const phase = event.failurePhase === 'post-test' ? 'after a test' : 'after the test file';
			const failureType = event.failurePhase ? `postcondition failure ${phase}` : 'fail';
			const type = event.knownFailing ? ' [unexpected pass]' : (event.failurePhase ? ` [${failureType}]` : '');
			prefix = colors.error(`${this.#plainOutput ? 'FAIL' : '✗'}${type}`);
		} else if (event.knownFailing) {
			prefix = colors.error(this.#plainOutput ? 'KNOWN FAIL' : '⚑');
		} else if (event.skip || event.todo || event.type === 'pending' || event.type === 'selected-test') {
			const type = event.skip ? 'skip' : (event.todo || event.type === 'selected-test' ? 'todo' : 'pending');
			prefix = (colors[type] ?? colors.log)(this.#plainOutput ? type.toUpperCase() : {skip: '−', todo: '○', pending: '◌'}[type]);
		} else if (event.type === 'test-passed') {
			prefix = colors.pass(this.#plainOutput ? 'PASS' : '✓');
			if (this.#serial && event.duration > this.#durationThreshold) {
				suffix = colors.duration(`(${prettyMs(event.duration)})`);
			}
		} else {
			prefix = colors.error(this.#plainOutput ? 'FAIL' : '✗');
		}

		const title = event.title ?? event.type;
		const label = shouldPrefixFile ? this.#prefixTitle(event.testFile, title) : title;
		return `${prefix} ${label}${suffix ? ' ' + suffix : ''}`;
	}

	formatResultLines(event, shouldPrefixFile = false, onComponent) {
		const lines = [this.formatResultTitle(event, shouldPrefixFile)];
		const details = this.formatResultDetails(event, onComponent && (component => {
			onComponent({...component, excerpts: component.excerpts?.map(excerpt => ({...excerpt, index: excerpt.index + 2}))});
		}));
		if (details) {
			lines.push('│', ...details.split(/\r?\n/).map(line => `│${line ? ` ${line}` : ''}`), '');
		}

		return lines;
	}

	writeFailureIndex() {
		const files = [...this.results.files].map(([file, result]) => ({
			file,
			result,
			failures: result.entries.filter(entry =>
				(entry.type === 'test-failed' || entry.type === 'hook-failed' || diagnosticTypes.has(entry.type))
				&& !(entry.type === 'worker-failed' && result.entries.some(other =>
					other.type === 'missing-ava-import' && Boolean(other.stale) === Boolean(entry.stale)))),
		})).filter(({failures}) => failures.length > 0);
		if (files.length === 0) {
			return;
		}

		for (const [heading, isTest] of failureIndexSections) {
			const entries = files.flatMap(({file, result, failures}) => failures
				.filter(entry => isTest ? entry.type === 'test-failed' : entry.type !== 'test-failed')
				.map(entry => ({file, result, entry})));
			if (entries.length === 0) {
				continue;
			}

			this.writeLine();
			this.writeLine(colors.title(heading));
			for (const {file, result, entry} of entries) {
				const title = isTest
					? colors.error(`${entry.title}${entry.knownFailing ? ' [unexpected pass]' : ''}`)
					: this.formatResultTitle(entry);
				const stale = entry.stale || result.stale ? ' (stale)' : '';
				this.writeLine(`${this.filePath(file, colors.file)} ${chalk.gray.dim(figures.pointerSmall)} ${title}${stale}`);
			}
		}
	}

	writeNotices() {
		if (!this.#notices?.items.size) {
			return;
		}

		this.ensureEmptyLine();
		this.writeLine(colors.title('Notices'));
		for (const notice of this.#notices.items.values()) {
			this.writeLine(formatNotice(notice, this.projectDir, this.#reportOutput));
		}
	}

	endRun() {
		this.#interactive?.reveal(true);
		withCorkedOutput(this.#activeReportOutput, () => {
			this.renderRunSummary();
			this.writeNotices();
		});
		this.#interactive?.render();
	}

	renderRunSummary() {
		this.stopProgress();
		for (const file of this.results.activeFiles) {
			this.writeFileResults(file);
		}

		for (const {heading, text} of this.formatUnattributedOutput()) {
			this.ensureEmptyLine();
			this.writeLine(heading);
			this.writeLine(text);
		}

		if (this.#outputPending) {
			this.#outputPending = false;
			this.ensureEmptyLine();
			for (const line of formatWorkerOutput(this.results)) {
				this.writeLine(line);
			}
		}

		this.writeSummary();
	}

	writeSummary({running = false} = {}) { // eslint-disable-line complexity
		if (!running && this.#emptyParallelRun) {
			this.writeLine('No files tested in this parallel run');
			this.writeLine();
			return;
		}

		const firstLinePostfix = !running && this.watching ? ` ${chalk.gray.dim(`[${new Date().toLocaleTimeString('en-US', {hour12: false})}]`)}` : '';

		if (!running && this.#selectionInsights.ignoredFilterPatternFiles.length > 0) {
			this.writeLine(colors.information(`${figures.warning} Paths for additional test files were disregarded:`));
			this.writeLine();
			for (const pattern of this.#selectionInsights.ignoredFilterPatternFiles) {
				this.writeLine(chalk.magenta(`* ${pattern}`));
			}

			this.writeLine();
			this.writeLine(colors.information('Files starting with underscores are never treated as test files.'));
			this.writeLine(colors.information('Files handled by @ava/typescript can only be selected if your configuration already selects them.'));
			this.writeLine();
		}

		if (!running && this.#selectionInsights.selectionCount === 0) {
			if (this.#selectionInsights.testFileCount === 0) {
				this.writeLine(colors.error(`${this.#failureMarker} Couldn’t find any files to test` + firstLinePostfix));
			} else {
				const {testFileCount: count} = this.#selectionInsights;
				// eslint-disable-next-line @stylistic/max-len
				this.writeLine(colors.error(`${this.#failureMarker} Based on your configuration, ${count} test ${plur('file was', 'files were', count)} found, but did not match the filters:` + firstLinePostfix));
				this.writeLine();
				for (const {pattern} of this.#selectionInsights.filter) {
					this.writeLine(colors.error(`* ${pattern}`));
				}
			}

			this.writeLine();
			return;
		}

		if (!running && this.#matching && this.#stats.selectedTests === 0) {
			this.writeLine(colors.error(`${this.#failureMarker} Couldn’t find any matching tests` + firstLinePostfix));
			this.writeFailureIndex();
			this.writeLine();
			return;
		}

		this.ensureEmptyLine();
		this.writeLine(colors.log(figures.line));
		this.writeLine(colors.title('Summary'));

		if (!running && this.#failFastEnabled && (this.#stats.remainingTests > 0 || this.#stats.files > this.#stats.finishedWorkers)) {
			let remaining = '';
			if (this.#stats.remainingTests > 0) {
				remaining += `At least ${this.#stats.remainingTests} ${plur('test was', 'tests were', this.#stats.remainingTests)} skipped`;
				if (this.#stats.files > this.#stats.finishedWorkers) {
					remaining += ', as well as ';
				}
			}

			if (this.#stats.files > this.#stats.finishedWorkers) {
				const skippedFileCount = this.#stats.files - this.#stats.finishedWorkers;
				remaining += `${skippedFileCount} ${plur('test file', 'test files', skippedFileCount)}`;
				if (this.#stats.remainingTests === 0) {
					remaining += ` ${plur('was', 'were', skippedFileCount)} skipped`;
				}
			}

			this.writeLine(colors.information(`\`--fail-fast\` is on. ${remaining}.`));
			this.writeLine();
		}

		if (!running && this.#stats.parallelRuns) {
			const {
				currentFileCount,
				currentIndex,
				totalRuns,
			} = this.#stats.parallelRuns;
			this.writeLine(colors.information(`Ran ${currentFileCount} test ${plur('file', currentFileCount)} out of ${this.#stats.files} for job ${currentIndex + 1} of ${totalRuns}`));
			this.writeLine();
		}

		this.writeLine(formatSummary(this.results, {ci: this.#plainOutput, running}) + firstLinePostfix);

		if (!running) {
			const snapshots = [
				this.#stats.updatedSnapshots > 0 && `${this.#stats.updatedSnapshots} ${plur('snapshot', this.#stats.updatedSnapshots)} updated`,
				this.#stats.removedSnapshots > 0 && `${this.#stats.removedSnapshots} ${plur('snapshot', this.#stats.removedSnapshots)} removed`,
			].filter(Boolean);
			if (snapshots.length > 0) {
				this.writeLine(colors.information(`${this.#plainOutput ? 'INFO' : figures.info} ${snapshots.join(' · ')}`));
			}

			const errors = [
				this.#stats.unhandledRejections > 0 && `${this.#stats.unhandledRejections} unhandled ${plur('rejection', this.#stats.unhandledRejections)}`,
				this.#stats.uncaughtExceptions > 0 && `${this.#stats.uncaughtExceptions} uncaught ${plur('exception', this.#stats.uncaughtExceptions)}`,
			].filter(Boolean);
			if (errors.length > 0) {
				this.writeLine(colors.error(`${this.#plainOutput ? 'FAIL' : figures.warning} ${errors.join(' · ')}`));
			}
		}

		this.writeFailureIndex();
		if (this.watching) {
			this.writeLine();
		}
	}
}
