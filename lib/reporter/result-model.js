const diagnosticTypes = new Set([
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
	}

	clear() {
		this.files.clear();
		this.activeFiles.clear();
		this.declared.clear();
		this.output = [];
	}

	replace(file, event, types) {
		const entry = file.entries.find(previous => previous.title === event.title && types.includes(previous.type));
		if (entry) {
			for (const key of Object.keys(entry)) {
				delete entry[key];
			}

			Object.assign(entry, event);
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
				this.replace(file, event, ['pending', 'selected-test', 'test-passed', 'test-failed']);

				break;
			}

			default: {
				if (event.type === 'hook-failed' || (event.type === 'hook-finished' && event.logs?.length > 0) || diagnosticTypes.has(event.type)) {
					file.entries.push(event);
				}
			}
		}
	}

	observe(event) {
		if (event.type === 'worker-stdout' || event.type === 'worker-stderr') {
			this.output.push({file: event.testFile, text: event.chunk.toString()});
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
			this.files.set(testFile, {entries, stale: false, finished: false});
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
