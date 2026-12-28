import {stripVTControlCharacters} from 'node:util';

const isFailed = event => [
	'test-failed',
	'hook-failed',
	'worker-failed',
	'internal-error',
	'uncaught-exception',
	'unhandled-rejection',
	'process-exit',
].includes(event.type);

const safe = value => [...stripVTControlCharacters(String(value))].map(character => {
	const code = character.codePointAt(0);
	return code < 32 || (code >= 127 && code <= 159) ? ' ' : character;
}).join('');

export default class ResultNavigation {
	rows = [];
	query = '';
	failureIndex = -1;

	constructor(reporter) {
		this.reporter = reporter;
	}

	invalidate() {
		this.rows = [];
		this.failureIndex = -1;
	}

	list() {
		const {reporter} = this;
		this.rows = [];
		this.failureIndex = -1;
		reporter.clearProgress();
		reporter.ensureEmptyLine();
		for (const [file, result] of reporter.results.files) {
			const name = safe(reporter.relativeFile(file));
			const entries = result.entries.filter(entry =>
				`${name} ${safe(entry.title ?? entry.type)}`.toLowerCase().includes(this.query));
			if (entries.length === 0 && (this.query || result.entries.length > 0)) {
				continue;
			}

			let state = 'finished';
			if (result.stale) {
				state = 'stale';
			} else if (!result.finished) {
				state = 'incomplete';
			} else if (result.entries.some(entry => entry.stale)) {
				state = 'partial';
			}

			reporter.writeLine(`${name} [${state}]`);
			for (const entry of entries) {
				this.rows.push({file, entry, result});
				const status = entry.type === 'selected-test' ? (entry.skip ? 'skip' : 'todo') : entry.type;
				reporter.writeLine(`  ${this.rows.length}. [${status}] ${safe(entry.title ?? entry.type)}${entry.stale ? ' [stale]' : ''}`);
			}
		}

		if (this.rows.length === 0) {
			reporter.writeLine('No matching results');
		}
	}

	show(index) {
		const row = this.rows[index];
		if (!row || !this.reporter.results.files.get(row.file)?.entries.includes(row.entry)) {
			this.reporter.writeLine('No result at that number. Type p to list results.');
			return;
		}

		const {reporter} = this;
		reporter.clearProgress();
		reporter.ensureEmptyLine();
		reporter.writeLine(`${safe(reporter.relativeFile(row.file))} › ${safe(row.entry.title ?? row.entry.type)}${row.result.stale || row.entry.stale ? ' [stale]' : ''}`);
		reporter.writeLogs(row.entry);
		if (row.entry.err) {
			reporter.writeLine();
			reporter.writeSerializedError(row.entry.err);
		} else if (!row.entry.logs?.length) {
			reporter.writeLine('No logs or error details');
		}
	}

	handle(line) {
		const command = line.trim();
		if (command === 'p') {
			this.list();
		} else if (command.startsWith('/')) {
			this.query = command.slice(1).toLowerCase();
			this.list();
		} else if (command === 'l') {
			this.query = '';
			this.list();
		} else if (/^v\s+\d+$/.test(command)) {
			this.show(Number(command.slice(1).trim()) - 1);
		} else if (command === 'n') {
			if (this.rows.length === 0) {
				this.list();
			}

			const failures = this.rows.map((row, index) => isFailed(row.entry) ? index : -1).filter(index => index !== -1);
			if (failures.length === 0) {
				this.reporter.writeLine('No matching failures');
			} else {
				this.failureIndex = (this.failureIndex + 1) % failures.length;
				this.show(failures[this.failureIndex]);
			}
		} else {
			return false;
		}

		return true;
	}
}
