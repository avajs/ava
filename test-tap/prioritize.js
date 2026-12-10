import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {test} from 'tap';

import {
	candidateTestPaths,
	deriveTestSuffix,
	mapSourceToTest,
	resolvePrioritizedFiles,
} from '../lib/prioritize.js';

test('deriveTestSuffix prefers .test when both patterns are present', t => {
	t.equal(deriveTestSuffix(['**/*.spec.{js,mjs,cjs}', '**/*.test.{js,mjs,cjs}']), '.test');
	t.end();
});

test('deriveTestSuffix returns .spec when only spec patterns are present', t => {
	t.equal(deriveTestSuffix(['**/*.spec.{js,mjs,cjs}']), '.spec');
	t.end();
});

test('deriveTestSuffix falls back to .test', t => {
	t.equal(deriveTestSuffix(['**/test/**/*.js']), '.test');
	t.equal(deriveTestSuffix([]), '.test');
	t.end();
});

test('mapSourceToTest maps a source file to its test counterpart', t => {
	t.equal(mapSourceToTest('foo.js', '.test'), 'foo.test.js');
	t.equal(mapSourceToTest('src/foo.ts', '.test'), 'src/foo.test.ts');
	t.equal(mapSourceToTest('foo.js', '.spec'), 'foo.spec.js');
	t.end();
});

test('mapSourceToTest passes test files through unchanged', t => {
	t.equal(mapSourceToTest('foo.test.js', '.test'), 'foo.test.js');
	t.equal(mapSourceToTest('foo.spec.js', '.test'), 'foo.spec.js');
	t.equal(mapSourceToTest('test/foo.js', '.test'), 'test/foo.js');
	t.equal(mapSourceToTest('tests/foo.js', '.test'), 'tests/foo.js');
	t.equal(mapSourceToTest('__tests__/foo.js', '.test'), '__tests__/foo.js');
	t.equal(mapSourceToTest('src/test.js', '.test'), 'src/test.js');
	t.equal(mapSourceToTest('test-foo.js', '.test'), 'test-foo.js');
	t.end();
});

test('mapSourceToTest preserves line numbers', t => {
	t.equal(mapSourceToTest('foo.js:4,7-9', '.test'), 'foo.test.js:4,7,8,9');
	t.end();
});

test('resolvePrioritizedFiles maps existing counterparts and reports missing ones', t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-prioritize-'));
	try {
		fs.mkdirSync(path.join(dir, 'src'));
		fs.writeFileSync(path.join(dir, 'src', 'foo.js'), '');
		fs.writeFileSync(path.join(dir, 'src', 'foo.test.js'), '');
		fs.writeFileSync(path.join(dir, 'src', 'bar.js'), '');

		const {files, missing} = resolvePrioritizedFiles(['src/foo.js', 'src/bar.js', 'src/missing.js'], {cwd: dir, suffix: '.test'});
		t.strictSame(files, ['src/foo.test.js']);
		t.strictSame(missing, [
			{source: 'src/bar.js', test: 'src/bar.test.js'},
			{source: 'src/missing.js', test: 'src/missing.test.js'},
		]);
	} finally {
		fs.rmSync(dir, {recursive: true, force: true});
	}

	t.end();
});

test('candidateTestPaths lists colocated, nested, mirrored and top-level candidates', t => {
	t.strictSame(candidateTestPaths('src/deep/foo.js', '.test'), [
		path.join('src', 'deep', 'foo.test.js'),
		path.join('src', 'deep', 'test', 'foo.test.js'),
		path.join('src', 'deep', 'tests', 'foo.test.js'),
		path.join('src', 'deep', '__tests__', 'foo.test.js'),
		path.join('test', 'deep', 'foo.test.js'),
		path.join('tests', 'deep', 'foo.test.js'),
		path.join('__tests__', 'deep', 'foo.test.js'),
		path.join('test', 'foo.test.js'),
		path.join('tests', 'foo.test.js'),
		path.join('__tests__', 'foo.test.js'),
		'foo.test.js',
	]);
	t.strictSame(candidateTestPaths('foo.js', '.test'), [
		'foo.test.js',
		path.join('test', 'foo.test.js'),
		path.join('tests', 'foo.test.js'),
		path.join('__tests__', 'foo.test.js'),
	]);
	t.end();
});

test('resolvePrioritizedFiles finds counterparts in a mirrored test directory', t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-prioritize-'));
	try {
		fs.mkdirSync(path.join(dir, 'src'));
		fs.mkdirSync(path.join(dir, 'test'));
		fs.writeFileSync(path.join(dir, 'src', 'foo.js'), '');
		fs.writeFileSync(path.join(dir, 'test', 'foo.test.js'), '');

		const {files, missing} = resolvePrioritizedFiles(['src/foo.js'], {cwd: dir, suffix: '.test'});
		t.strictSame(files, [path.join('test', 'foo.test.js')]);
		t.strictSame(missing, []);
	} finally {
		fs.rmSync(dir, {recursive: true, force: true});
	}

	t.end();
});

test('resolvePrioritizedFiles passes directories through unchanged', t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-prioritize-'));
	try {
		fs.mkdirSync(path.join(dir, 'src'));

		const {files, missing} = resolvePrioritizedFiles(['src'], {cwd: dir, suffix: '.test'});
		t.strictSame(files, ['src']);
		t.strictSame(missing, []);
	} finally {
		fs.rmSync(dir, {recursive: true, force: true});
	}

	t.end();
});
