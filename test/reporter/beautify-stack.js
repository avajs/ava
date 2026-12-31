import path from 'node:path';
import process from 'node:process';
import {fileURLToPath, pathToFileURL} from 'node:url';

import test from '@ava/test';

import beautifyStack from '../../lib/reporter/beautify-stack.js';

test('shortens local file URLs to valid paths rather than URLs with relative hosts', t => {
	const first = pathToFileURL(path.resolve('failing.test.js'));
	const second = pathToFileURL(path.resolve('folder with spaces/file #1.js'));
	const unsafe = pathToFileURL(path.resolve('file\u{1B}[2Jname.js'));
	t.deepEqual(beautifyStack([
		'Error: failure',
		`    at ${first.href}:4:4`,
		`    at user (${second.href}:8:2)`,
		`    at ${unsafe.href}:10:3`,
		'    at external (file:///other/example.js:1:2)',
	].join('\n')), [
		path.relative(process.cwd(), fileURLToPath(first)).replaceAll('\\', '/') + ':4:4',
		`user (${path.relative(process.cwd(), fileURLToPath(second)).replaceAll('\\', '/')}:8:2)`,
		'filename.js:10:3',
		'external (file:///other/example.js:1:2)',
	]);
});

test('filters AVA internals by their actual location', t => {
	const root = new URL('../../', import.meta.url);
	const libFile = new URL('lib/assert.js', root);
	const workerFile = new URL('lib/worker/main.js', root);
	const nestedFile = new URL('lib/plugin-support/reporter-host.js', root);
	const entrypoint = new URL('entrypoints/cli.js', root);
	const userFile = new URL('test-tap/fixture/infinity-stack-trace.js', root);
	const sibling = new URL('lib-other/example.js', root);
	const stack = [
		'Error',
		`    at assertion (${libFile.href}:1:2)`,
		`    at worker (${fileURLToPath(workerFile)}:3:4)`,
		`    at plugin (${nestedFile.href}:5:6)`,
		`    at ${entrypoint.href}:7:8`,
		`    at user (${userFile.href}:9:10)`,
		`    at sibling (${sibling.href}:11:12)`,
		'    at unrelated (file:///other/ava/lib/assert.js:13:14)',
	].join('\n');

	const result = beautifyStack(stack);
	t.is(result.length, 3);
	t.regex(result[0], /user .*infinity-stack-trace\.js:9:10/);
	t.regex(result[1], /sibling .*lib-other\/example\.js:11:12/);
	t.regex(result[2], /unrelated .*\/other\/ava\/lib\/assert\.js:13:14/);
});

test('omits the error message preceding the first frame', t => {
	t.deepEqual(beautifyStack([
		'AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value:',
		'',
		'  assert.ok(false)',
		'',
		'    at file:///other/example.js:1:2',
	].join('\n')), ['file:///other/example.js:1:2']);
});

test('retains Promise frames while filtering Node internals', t => {
	const result = beautifyStack([
		'Error',
		'    at async Promise.all (index 0)',
		'    at new Promise (<anonymous>)',
		'    at processTicksAndRejections (node:internal/process/task_queues:103:5)',
	].join('\n'));

	t.deepEqual(result, [
		'async Promise.all (index 0)',
		'new Promise (<anonymous>)',
	]);
});
