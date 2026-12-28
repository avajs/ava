import {execFile} from 'node:child_process';
import process from 'node:process';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

import {test} from 'tap';

import './helper/chalk0.js'; // eslint-disable-line import-x/no-unassigned-import
import formatLog from '../lib/format-log.js';

const execFileAsync = promisify(execFile);

test('empty and single-argument logs', t => {
	t.equal(formatLog(), '');
	t.equal(formatLog(''), '');
	t.equal(formatLog('plain string'), 'plain string');
	t.equal(formatLog('%s'), '%s');
	t.equal(formatLog('%%'), '%%');
	t.equal(formatLog('100%%'), '100%%');
	t.end();
});

test('non-string first argument does not interpolate placeholders', t => {
	t.equal(formatLog(123, '%s', 'a'), '123 %s a');
	t.equal(formatLog({a: 1}, '%s', 'b'), '{\n  a: 1,\n} %s b');
	t.end();
});

test('%s string conversion', t => {
	t.equal(formatLog('%s', 'hello'), 'hello');
	t.equal(formatLog('%s', 42), '42');
	t.equal(formatLog('%s', true), 'true');
	t.equal(formatLog('%s', null), 'null');
	t.equal(formatLog('%s', undefined), 'undefined');
	t.equal(formatLog('%s', Symbol('x')), 'Symbol(x)');
	t.equal(formatLog('%s', 42n), '42');
	t.equal(formatLog('%s', {a: 1}), '[object Object]');
	t.equal(formatLog('%s', [1, 2, 3]), '1,2,3');
	t.equal(formatLog('%s', Object.create(null)), '[object Object]');
	const nullProtoWithTag = Object.assign(Object.create(null), {[Symbol.toStringTag]: 'Custom'});
	t.equal(formatLog('%s', nullProtoWithTag), '[object Custom]');
	t.equal(formatLog('%s', {
		toString() {
			return 'custom';
		},
	}), 'custom');
	t.throws(() => formatLog('%s', {
		toString() {
			throw new Error('toString failure');
		},
	}), {message: 'toString failure'});
	t.end();
});

test('%d, %i, and %f numeric conversions', t => {
	t.equal(formatLog('%d', 42), '42');
	t.equal(formatLog('%d', '42.5'), '42.5');
	t.equal(formatLog('%d', '42px'), 'NaN');
	t.equal(formatLog('%d', 42n), '42n');
	t.equal(formatLog('%d', Symbol('s')), 'NaN');

	t.equal(formatLog('%i', 42.9), '42');
	t.equal(formatLog('%i', '42.9'), '42');
	t.equal(formatLog('%i', '42px'), '42');
	t.equal(formatLog('%i', '0x10'), '16');
	t.equal(formatLog('%i', 42n), '42n');
	t.equal(formatLog('%i', Symbol('s')), 'NaN');

	t.equal(formatLog('%f', 42.5), '42.5');
	t.equal(formatLog('%f', '42.5px'), '42.5');
	t.equal(formatLog('%f', 42n), '42');
	t.equal(formatLog('%f', Symbol('s')), 'NaN');
	t.end();
});

test('%j JSON conversion', t => {
	t.equal(formatLog('%j', {a: 1}), '{"a":1}');
	t.equal(formatLog('%j', undefined), 'undefined');
	t.equal(formatLog('%j', () => {}), 'undefined');
	t.equal(formatLog('%j', Symbol('s')), 'undefined');

	const circular = {a: 1};
	circular.self = circular;
	t.equal(formatLog('%j', circular), '[Circular]');

	const shared = {a: 1};
	t.equal(formatLog('%j', [shared, shared]), '[{"a":1},{"a":1}]');

	t.throws(() => formatLog('%j', 42n), TypeError);
	t.throws(() => formatLog('%j', {
		toJSON() {
			throw new Error('toJSON failure');
		},
	}), {message: 'toJSON failure'});
	t.end();
});

test('%o and %O Concordance formatting', t => {
	const value = {a: 1, b: [2, 3]};
	const expected = '{\n  a: 1,\n  b: [\n    2,\n    3,\n  ],\n}';
	t.equal(formatLog('%o', value), expected);
	t.equal(formatLog('%O', value), expected);
	t.end();
});

test('%% escaped percent and unsupported tokens', t => {
	t.equal(formatLog('100%% %s', 'ok'), '100% ok');
	t.equal(formatLog('%%%s', 'a'), '%a');
	t.equal(formatLog('%%s', 'a'), '%s a');
	t.equal(formatLog('%s %%', 'a'), 'a %');
	t.equal(formatLog('hello %x world', 'foo'), 'hello %x world foo');
	t.equal(formatLog('100%', 'foo'), '100% foo');
	t.equal(formatLog('%c%s', 'hi'), '%chi');
	t.end();
});

test('multiple placeholders, missing arguments, and extra arguments', t => {
	t.equal(
		formatLog('user=%s count=%d int=%i float=%f json=%j obj=%o', 'ada', '3.5', '7px', '1.25', {ok: true}, {x: 1}),
		'user=ada count=3.5 int=7 float=1.25 json={"ok":true} obj={\n  x: 1,\n}',
	);
	t.equal(formatLog('%s %d %o', 'only-one'), 'only-one %d %o');
	t.equal(formatLog('hello %s', 'world', 'extra', {a: 1}), 'hello world extra {\n  a: 1,\n}');
	t.equal(formatLog('', 'a'), ' a');
	t.equal(formatLog('%s', '', 'extra'), ' extra');
	t.equal(formatLog('%s', '%d', 42), '%d 42');
	t.end();
});

test('loads concordance lazily', async t => {
	const formatLogUrl = new URL('../lib/format-log.js', import.meta.url).href;
	const script = String.raw`
		import assert from 'node:assert/strict';
		import {createRequire} from 'node:module';
		import formatLog from ${JSON.stringify(formatLogUrl)};

		const require = createRequire(import.meta.url);
		const concordancePath = require.resolve('concordance');

		assert.equal(formatLog('plain'), 'plain');
		assert.equal(formatLog('%s %d %i %f %j %%', 'a', 1, '2.9', '3.5', {ok: true}), 'a 1 2 3.5 {"ok":true} %');
		assert.equal(Object.hasOwn(require.cache, concordancePath), false);

		assert.equal(formatLog('%o', {a: 1}), '{\n  a: 1,\n}');
		assert.equal(Object.hasOwn(require.cache, concordancePath), true);
	`;

	await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
		cwd: fileURLToPath(new URL('..', import.meta.url)),
		env: {...process.env, FORCE_COLOR: '0'},
	});
	t.pass();
});
