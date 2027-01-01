import {Buffer} from 'node:buffer';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import test from '@ava/test';
import sinon from 'sinon';

import fork from '../../lib/fork.js';
import openWorkerOutputFiles from '../../lib/worker-output-files.js';

test('pauses worker output while asynchronous writes are pending', async t => {
	t.timeout(10_000);
	const first = Promise.withResolvers();
	const release = Promise.withResolvers();
	t.teardown(() => release.resolve());
	let chunks = 0;
	const projectDir = fileURLToPath(new URL('../../', import.meta.url));
	const worker = await fork(fileURLToPath(new URL('fixtures/worker-output-exit.js', import.meta.url)), {
		projectDir, workerThreads: false, chalkOptions: {level: 0}, experiments: {}, globs: {extensions: ['js'], filePatterns: []},
	}, [], (type => {
		if (type !== 'worker-stdout') {
			return undefined;
		}

		chunks++;
		first.resolve();
		return release.promise;
	}));
	t.teardown(() => worker.exit());
	await first.promise;
	await delay(50);
	t.is(chunks, 1);
	release.resolve();
	await worker.promise;
	t.true(chunks > 1);
});

test.serial('serializes writes, completes partial writes, and propagates failures', async t => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ava-worker-output-'));
	t.teardown(() => fs.rm(directory, {recursive: true, force: true}));
	const open = sinon.spy(fs, 'open');
	const output = await openWorkerOutputFiles({cwd: directory, stdout: 'output', stderr: 'output'});
	open.restore();
	const file = await open.firstCall.returnValue;
	let isClosed = false;
	t.teardown(async () => {
		if (!isClosed) {
			await output.close();
		}
	});
	const write = file.write.bind(file);
	const stub = sinon.stub(file, 'write');
	t.teardown(() => stub.restore());
	const {promise, resolve} = Promise.withResolvers();
	stub.callsFake(async (buffer, offset) => {
		await promise;
		return write(buffer, offset, Math.min(2, buffer.length - offset));
	});
	const first = output.write('worker-stdout', Buffer.from('abc'));
	const second = output.write('worker-stderr', Buffer.from('de'));
	await Promise.resolve();
	t.is(stub.callCount, 1);
	resolve();
	await Promise.all([first, second]);
	t.is(await fs.readFile(path.join(directory, 'output'), 'utf8'), 'abcde');
	const bytes = Buffer.from([0x1B, 0x07, 0xFF]);
	await output.write('worker-stderr', bytes);
	t.deepEqual(await fs.readFile(path.join(directory, 'output')), Buffer.concat([Buffer.from('abcde'), bytes]));
	const error = Object.assign(new Error('disk full'), {code: 'ENOSPC'});
	stub.rejects(error);
	await t.throwsAsync(output.write('worker-stdout', Buffer.from('x')), {is: error});
	const closing = output.close();
	isClosed = true;
	await t.throwsAsync(closing, {is: error});
});
