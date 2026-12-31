import path from 'node:path';

const noticeLevels = new Set(['info', 'warning', 'error']);
const scopeTypes = new Set(['session', 'run', 'file']);
const noticeKey = notice => JSON.stringify([notice.source, notice.id]);
const noticeRevision = notice => JSON.stringify([notice.level, notice.message, notice.scope.type, notice.scope.testFile, notice.locations]);

export function normalizeNotice(notice) {
	if (!notice || typeof notice !== 'object'
		|| typeof notice.id !== 'string' || notice.id.length === 0
		|| typeof notice.source !== 'string' || notice.source.length === 0
		|| !noticeLevels.has(notice.level)
		|| typeof notice.message !== 'string') {
		throw new TypeError('Invalid notice');
	}

	const scope = notice.scope ?? {type: 'session'};
	if (!scope || !scopeTypes.has(scope.type)
		|| (scope.type !== 'session' && (!Number.isSafeInteger(scope.runId) || scope.runId < 1))
		|| (scope.type === 'file' && (typeof scope.testFile !== 'string' || !path.isAbsolute(scope.testFile)))) {
		throw new TypeError('Invalid notice scope');
	}

	return {
		id: notice.id, source: notice.source, level: notice.level, message: notice.message,
		...notice.source === 'ava' && Array.isArray(notice.locations) && {
			locations: notice.locations.filter(file => typeof file === 'string' && path.isAbsolute(file)),
		},
		scope: {
			type: scope.type,
			...scope.type !== 'session' && {runId: scope.runId},
			...scope.type === 'file' && {testFile: scope.testFile},
		},
	};
}

export default class Notices {
	items = new Map();
	viewed = new Map();
	listeners = new Set();
	runId = 0;

	subscribe(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	publish(input) {
		const notice = normalizeNotice(input);
		if (notice.scope.type !== 'session' && notice.scope.runId !== this.runId) {
			return;
		}

		const key = noticeKey(notice);
		const previous = this.items.get(key);
		if (previous && previous.level === notice.level && previous.message === notice.message
			&& JSON.stringify(previous.scope) === JSON.stringify(notice.scope)
			&& JSON.stringify(previous.locations) === JSON.stringify(notice.locations)) {
			return;
		}

		const retained = previous ? Object.assign(previous, notice) : notice;
		this.items.set(key, retained);
		for (const listener of this.listeners) {
			listener({type: 'published', notice: retained});
		}
	}

	get unreadCount() {
		return this.items.values().filter(notice => this.viewed.get(noticeKey(notice)) !== noticeRevision(notice)).toArray().length;
	}

	markViewed() {
		if (this.unreadCount === 0) {
			return;
		}

		for (const notice of this.items.values()) {
			this.viewed.set(noticeKey(notice), noticeRevision(notice));
		}

		for (const listener of this.listeners) {
			listener({type: 'viewed'});
		}
	}

	startRun(runId) {
		this.runId = runId;
		let isRemoved = false;
		for (const [key, notice] of this.items) {
			if (notice.scope.type === 'session' || notice.scope.runId === runId) {
				continue;
			}

			this.items.delete(key);
			isRemoved = true;
		}

		if (isRemoved) {
			for (const listener of this.listeners) {
				listener({type: 'reset'});
			}
		}
	}
}
