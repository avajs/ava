import {Buffer} from 'node:buffer';

export const outputTailLimit = 64 * 1024;

export const diagnosticTypes = new Set([
	'internal-error',
	'line-number-selection-error',
	'missing-ava-import',
	'process-exit',
	'shared-worker-error',
	'uncaught-exception',
	'unhandled-rejection',
	'worker-failed',
]);

export default class ResultModel {
	files = new Map();
	activeFiles = new Set();
	matching = false;
	declared = new Map();
	output = [];
	outputBytes = 0;
	outputElided = 0;
	unattributedOutput = [];

	constructor({includeQuietHooks = false} = {}) {
		this.includeQuietHooks = includeQuietHooks;
	}

	startRun({retain, matching = false}) {
		if (!retain) {
			this.files.clear();
		}

		for (const file of this.files.values()) {
			file.stale = true;
			for (const entry of file.entries) {
				entry.stale = true;
			}
		}

		this.matching = matching;
		this.activeFiles.clear();
		this.declared.clear();
		this.output = [];
		this.outputBytes = 0;
		this.outputElided = 0;
		this.unattributedOutput = [];
	}

	clear() {
		this.files.clear();
		this.activeFiles.clear();
		this.declared.clear();
		this.output = [];
		this.outputBytes = 0;
		this.outputElided = 0;
		this.unattributedOutput = [];
	}

	replace(file, event, types, shouldPreserveOutput = false) {
		const entry = file.entries.find(previous => previous.title === event.title && types.includes(previous.type));
		if (entry) {
			const output = shouldPreserveOutput ? entry.output : undefined;
			for (const key of Object.keys(entry)) {
				delete entry[key];
			}

			Object.assign(entry, event);
			if (output) {
				entry.output = output;
			}
		} else {
			file.entries.push({...event});
		}
	}

	forgetFile(file) {
		this.files.delete(file);
		this.activeFiles.delete(file);
	}

	recordFile(file, event) {
		switch (event.type) {
			case 'worker-finished': {
				file.finished = !event.forcedExit && file.entries.every(entry => entry.type !== 'pending' || entry.stale);
				const declared = this.declared.get(event.testFile);
				if (declared && file.finished) {
					file.entries = file.entries.filter(entry => !entry.stale || !['pending', 'selected-test', 'test-passed', 'test-failed'].includes(entry.type) || declared.has(entry.title));
				}

				break;
			}

			case 'selected-test': {
				const entry = event.skip || event.todo ? event : {...event, type: 'pending'};
				this.replace(file, entry, ['pending', 'selected-test', 'test-passed', 'test-failed']);

				break;
			}

			case 'test-passed':
			case 'test-failed': {
				this.replace(file, event, ['pending', 'selected-test', 'test-passed', 'test-failed'], true);

				break;
			}

			default: {
				if (event.type === 'hook-failed' || event.type === 'hook-finished') {
					const staleHook = file.entries.findIndex(previous => previous.stale && previous.type === 'hook-finished' && previous.title === event.title);
					if (staleHook !== -1) {
						file.entries.splice(staleHook, 1);
					}

					file.hooks.set(event.outputId, event);
					const entry = file.entries.find(previous => !previous.stale && previous.outputId === event.outputId && previous.type === 'hook-pending');
					if (entry) {
						const {output} = entry;
						Object.assign(entry, event, {output});
					} else if (event.type === 'hook-failed' || event.logs?.length > 0 || this.includeQuietHooks) {
						file.entries.push(event);
					}
				} else if (diagnosticTypes.has(event.type)) {
					file.entries.push(event);
				}
			}
		}
	}

	addOutputTail(file, chunk) {
		const bytes = Buffer.from(chunk);
		const last = this.output.at(-1);
		if (last && last.file === file && last.bytes.length + bytes.length <= 4096) {
			last.bytes = Buffer.concat([last.bytes, bytes]);
		} else {
			this.output.push({file, bytes});
		}

		this.outputBytes += bytes.length;
		while (this.outputBytes > outputTailLimit) {
			const first = this.output[0];
			const removed = Math.min(this.outputBytes - outputTailLimit, first.bytes.length);
			this.outputElided += removed;
			this.outputBytes -= removed;
			if (removed === first.bytes.length) {
				this.output.shift();
			} else {
				first.bytes = Buffer.from(first.bytes.subarray(removed));
			}
		}
	}

	observe(event) {
		if (event.type === 'worker-stdout' || event.type === 'worker-stderr') {
			this.addOutputTail(event.testFile, event.chunk);
			return;
		}

		if (event.type === 'test-output' && !event.context) {
			this.unattributedOutput.push(event);
			return;
		}

		if (event.type === 'interrupt' || event.type === 'timeout') {
			for (const [file, tests] of event.pendingTestsLogs) {
				const result = this.files.get(file);
				for (const entry of result?.entries ?? []) {
					if (entry.type === 'pending' && !entry.stale) {
						entry.logs = tests.get(entry.title) ?? entry.logs;
					}
				}
			}

			return;
		}

		if (!event.testFile || event.type === 'stats') {
			return;
		}

		const {testFile} = event;
		if (!this.activeFiles.has(testFile)) {
			this.activeFiles.add(testFile);
			const entries = this.files.get(testFile)?.entries ?? [];
			this.files.set(testFile, {
				entries, hooks: new Map(), stale: false, finished: false,
			});
		}

		if (event.type === 'test-output') {
			const file = this.files.get(testFile);
			const {context} = event;
			let entry = context.type === 'test'
				? file.entries.find(previous => previous.title === context.title && !previous.stale && ['pending', 'test-passed', 'test-failed'].includes(previous.type))
				: file.entries.find(previous => !previous.stale && previous.outputId === context.id && previous.type.startsWith('hook-'));
			if (!entry) {
				entry = context.type === 'test'
					? {type: 'pending', title: context.title, testFile}
					: {
						...file.hooks.get(context.id) ?? {
							type: 'hook-pending', title: context.title, outputId: context.id, testFile,
						},
					};
				file.entries.push(entry);
			}

			(entry.output ??= []).push({label: event.label, chunk: Buffer.from(event.chunk)});
			return;
		}

		if (event.type === 'declared-test') {
			if (!this.declared.has(testFile)) {
				this.declared.set(testFile, new Set());
			}

			this.declared.get(testFile).add(event.title);
		}

		this.recordFile(this.files.get(testFile), event);
	}
}
