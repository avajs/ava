import {pathToFileURL} from 'node:url';

import test from '@ava/test';

import {fixture, resolveFixtureDirectory} from '../helpers/exec.js';

test('a-okay', async t => {
	const result = await fixture([]);
	t.is(result.stats.passed.length, 3);
});

test('failing imported macros report test file excerpt and beautified stack', async t => {
	const cwd = resolveFixtureDirectory('imported-failures');
	const result = await t.throwsAsync(fixture(['test.js'], {cwd}));

	t.is(result.stats.failed.length, 3);

	const testFileUrl = pathToFileURL(resolveFixtureDirectory('imported-failures', 'test.js')).toString();
	const byTitle = new Map(result.stats.failed.map(entry => [entry.title, result.stats.getError(entry)]));

	t.deepEqual(byTitle.get('function macro failure').source, {
		isDependency: false,
		isWithinProject: true,
		file: testFileUrl,
		line: 5,
	});
	t.deepEqual(byTitle.get('2 + 3 = 6').source, {
		isDependency: false,
		isWithinProject: true,
		file: testFileUrl,
		line: 7,
	});
	t.deepEqual(byTitle.get('async macro failure').source, {
		isDependency: false,
		isWithinProject: true,
		file: testFileUrl,
		line: 9,
	});

	t.regex(result.stdout, /test\.js:5/);
	t.regex(result.stdout, /test\('function macro failure', failingMacro, 1, 2, 4\);/);
	t.regex(result.stdout, /test\.js:7/);
	t.regex(result.stdout, /test\(failingObjectMacro, 2, 3, 6\);/);
	t.regex(result.stdout, /test\.js:9/);
	t.regex(result.stdout, /test\('async macro failure', asyncFailingMacro, 3, 4, 8\);/);
	t.regex(result.stdout, /› failingMacro \(.*_macros\.js:4:/);
	t.regex(result.stdout, /› exec \(.*_macros\.js:9:/);
	t.regex(result.stdout, /› asyncFailingMacro \(.*_macros\.js:18:/);
	t.notRegex(result.stdout, /at ExecutionContext\.is/);
	t.notRegex(result.stdout, /at Runnable\.fn/);
});

test('failing imported macro in hook reports hook declaration excerpt', async t => {
	const cwd = resolveFixtureDirectory('imported-failures');
	const result = await t.throwsAsync(fixture(['hook.js'], {cwd}));

	t.is(result.stats.failedHooks.length, 1);
	const error = result.stats.getError(result.stats.failedHooks[0]);
	t.deepEqual(error.source, {
		isDependency: false,
		isWithinProject: true,
		file: pathToFileURL(resolveFixtureDirectory('imported-failures', 'hook.js')).toString(),
		line: 5,
	});

	t.regex(result.stdout, /hook\.js:5/);
	t.regex(result.stdout, /test\.beforeEach\(failingHookMacro\);/);
	t.regex(result.stdout, /› failingHookMacro \(.*_macros\.js:22:/);
});

test('failing imported macro reports test file location in TAP output', async t => {
	const cwd = resolveFixtureDirectory('imported-failures');
	const result = await t.throwsAsync(fixture(['--tap', 'test.js'], {cwd}));

	t.regex(result.stdout, /at:(?:\s+>-)?\s+\S*test\.js:5/);
	t.regex(result.stdout, /at:(?:\s+>-)?\s+\S*test\.js:7/);
	t.regex(result.stdout, /at:(?:\s+>-)?\s+\S*test\.js:9/);
});
