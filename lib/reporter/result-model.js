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

const testEntryTypes = new Set([
	'pending',
	'selected-test',
	'test-passed',
	'test-failed',
]);

const testResultTypes = new Set([
	'pending',
	'test-passed',
	'test-failed',
]);

export default class ResultModel {
	#files = new Map();
	#activeFiles = new Set();
	#declared = new Map();
	#output = [];
	#outputBytes = 0;
	#outputElided = 0;
	#unattributedOutput = [];
	#includeQuietHooks;

	constructor({includeQuietHooks = false} = {}) {
		this.#includeQuietHooks = includeQuietHooks;
	}

	#replace(file, event, types, shouldPreserveOutput = false) {
		const entry = file.entries.find(previous => previous.title === event.title && types.has(previous.type));
		// Mutate existing entries to retain their identity, meaning we do not require other stable keys.
		if (entry) {
			const {output} = entry;
			for (const key of Object.keys(entry)) {
				if (!Object.hasOwn(event, key)) {
					delete entry[key];
				}
			}

			Object.assign(entry, event);
			if (shouldPreserveOutput) {
				entry.output = output;
			}
		} else {
			file.entries.push({...event});
		}
	}

	#recordFile(file, event) {
		switch (event.type) {
			case 'worker-finished': {
				file.finished = !event.forcedExit && file.entries.every(entry => entry.type !== 'pending' || entry.stale);
				const declared = this.#declared.get(event.testFile);
				if (declared && file.finished) {
					file.entries = file.entries.filter(entry => !entry.stale || !testEntryTypes.has(entry.type) || declared.has(entry.title));
				}

				break;
			}

			case 'selected-test': {
				const entry = event.skip || event.todo ? event : {...event, type: 'pending'};
				this.#replace(file, entry, testEntryTypes);

				break;
			}

			case 'test-passed':
			case 'test-failed': {
				this.#replace(file, event, testEntryTypes, true);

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
					} else if (event.type === 'hook-failed' || event.logs?.length > 0 || this.#includeQuietHooks) {
						file.entries.push(event);
					}
				} else if (diagnosticTypes.has(event.type)) {
					file.entries.push(event);
				}
			}
		}
	}

	#addOutputTail(file, chunk) {
		const bytes = Buffer.from(chunk);
		const last = this.#output.at(-1);
		if (last && last.file === file && last.bytes.length + bytes.length <= 4096) {
			last.bytes = Buffer.concat([last.bytes, bytes]);
		} else {
			this.#output.push({file, bytes});
		}

		this.#outputBytes += bytes.length;
		while (this.#outputBytes > outputTailLimit) {
			const first = this.#output[0];
			const removed = Math.min(this.#outputBytes - outputTailLimit, first.bytes.length);
			this.#outputElided += removed;
			this.#outputBytes -= removed;
			if (removed === first.bytes.length) {
				this.#output.shift();
			} else {
				first.bytes = Buffer.from(first.bytes.subarray(removed));
			}
		}
	}

	get files() {
		return this.#files;
	}

	get activeFiles() {
		return this.#activeFiles;
	}

	get output() {
		return this.#output;
	}

	get outputBytes() {
		return this.#outputBytes;
	}

	get outputElided() {
		return this.#outputElided;
	}

	get unattributedOutput() {
		return this.#unattributedOutput;
	}

	startRun({retain}) {
		if (!retain) {
			this.#files.clear();
		}

		for (const file of this.#files.values()) {
			file.stale = true;
			for (const entry of file.entries) {
				entry.stale = true;
			}
		}

		this.#activeFiles.clear();
		this.#declared.clear();
		this.#output = [];
		this.#outputBytes = 0;
		this.#outputElided = 0;
		this.#unattributedOutput = [];
	}

	clear() {
		this.#files.clear();
		this.#activeFiles.clear();
		this.#declared.clear();
		this.#output = [];
		this.#outputBytes = 0;
		this.#outputElided = 0;
		this.#unattributedOutput = [];
	}

	forgetFile(file) {
		this.#files.delete(file);
		this.#activeFiles.delete(file);
	}

	updatePendingLogs(pendingTestsLogs) {
		for (const [file, tests] of pendingTestsLogs) {
			const result = this.#files.get(file);
			for (const entry of result?.entries ?? []) {
				if (entry.type === 'pending' && !entry.stale) {
					entry.logs = tests.get(entry.title) ?? entry.logs;
				}
			}
		}
	}

	observe(event) {
		if (event.type === 'worker-stdout' || event.type === 'worker-stderr') {
			this.#addOutputTail(event.testFile, event.chunk);
			return;
		}

		if (event.type === 'test-output' && !event.context) {
			this.#unattributedOutput.push(event);
			return;
		}

		if (event.type === 'interrupt' || event.type === 'timeout') {
			this.updatePendingLogs(event.pendingTestsLogs);
			return;
		}

		if (!event.testFile || event.type === 'stats') {
			return;
		}

		const {testFile} = event;
		if (!this.#activeFiles.has(testFile)) {
			this.#activeFiles.add(testFile);
			const entries = this.#files.get(testFile)?.entries ?? [];
			this.#files.set(testFile, {
				entries, hooks: new Map(), stale: false, finished: false,
			});
		}

		if (event.type === 'test-output') {
			const file = this.#files.get(testFile);
			const {context} = event;
			let entry = context.type === 'test'
				? file.entries.find(previous => previous.title === context.title && !previous.stale && testResultTypes.has(previous.type))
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
			if (!this.#declared.has(testFile)) {
				this.#declared.set(testFile, new Set());
			}

			this.#declared.get(testFile).add(event.title);
		}

		this.#recordFile(this.#files.get(testFile), event);
	}
}
