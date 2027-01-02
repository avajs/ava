import {stripVTControlCharacters} from 'node:util';

import colors from './colors.js';

export const spinnerFrames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const pluralizedCategories = new Set(['known failure', 'hook failure', 'error']);
const categories = [
	['passed', '✓', 'pass'],
	['failed', '✗', 'error'],
	['known failure', '⚑', 'error'],
	['hook failure', '!', 'error'],
	['error', '!', 'error'],
	['skipped', '−', 'skip'],
	['todo', '○', 'todo'],
	['pending', '◌', 'log'],
];

function categoryOf(entry) {
	switch (entry.type) {
		case 'test-passed': {
			return entry.knownFailing ? 'known failure' : 'passed';
		}

		case 'selected-test': {
			return entry.skip ? 'skipped' : 'todo';
		}

		case 'pending': {
			return 'pending';
		}

		case 'hook-finished': {
			return undefined;
		}

		case 'test-failed': {
			return 'failed';
		}

		case 'hook-failed': {
			return 'hook failure';
		}

		default: {
			return 'error';
		}
	}
}

export default function formatSummary(results, {running = false, indicator = '✦', width = Infinity, ci = false} = {}) {
	const counts = new Map(categories.map(([name]) => [name, {total: 0, stale: 0}]));
	const countEntry = (entry, file) => {
		const category = categoryOf(entry);
		if (!category) {
			return;
		}

		const count = counts.get(category);
		count.total++;
		count.stale += Number(Boolean(entry.stale || file.stale));
	};

	for (const result of results.files.values()) {
		for (const entry of result.entries) {
			countEntry(entry, result);
		}
	}

	const labels = {
		passed: 'PASS', failed: 'FAIL', 'known failure': 'KNOWN FAIL', 'hook failure': 'HOOK FAIL',
		error: 'ERROR', skipped: 'SKIP', todo: 'TODO', pending: 'PENDING',
	};
	const render = compact => categories.flatMap(([name, symbol, color]) => {
		const {total, stale} = counts.get(name);
		if (!total) {
			return [];
		}

		const label = total !== 1 && pluralizedCategories.has(name) ? `${name}s` : name;
		const suffix = stale ? (compact ? `(${stale}~)` : ` (${stale} stale)`) : '';
		return [colors[color](ci ? `${labels[name]} ${total} ${label}${suffix}` : `${total}${compact ? symbol : ` ${label}`}${suffix}`)];
	}).join(ci ? '\n' : ' · ');
	if (ci) {
		return render(false) || (running ? 'Running tests' : 'No results');
	}

	const full = `${indicator} ${render(false) || (running ? 'Running tests' : 'No results')}`;
	return stripVTControlCharacters(full).length <= width ? full : `${indicator} ${render(true) || (running ? 'Running tests' : 'No results')}`;
}
