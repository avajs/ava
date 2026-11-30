import test from '../../../entrypoints/main.js';
import {registerSharedWorker} from '../../../entrypoints/plugin.js';

const worker = registerSharedWorker({
	filename: new URL('_shared-worker-failure.js', import.meta.url),
	supportedProtocols: ['ava-4'],
});

test('passes', async t => {
	await worker.available;
	const replies = worker.publish('crash').replies();
	await t.throwsAsync(replies.next(), {message: 'The shared worker is no longer available'});
});
