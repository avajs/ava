import path from 'node:path';

import test from '@ava/test';
import figures from 'figures';

import {chalk} from '../../lib/chalk.js';
import prefixTitle from '../../lib/reporter/prefix-title.js';

const sep = ' ' + chalk.gray.dim(figures.pointerSmall) + ' ';
const extensions = ['js'];

test('removes base if found at start of path', t => {
	t.is(prefixTitle(extensions, `test${path.sep}`, path.normalize('test/run-status.js'), 'title'), `run-status${sep}title`);
});

test('does not remove base if found but not at start of path', t => {
	t.is(prefixTitle(extensions, path.sep, path.normalize('test/run-status.js'), 'title'), `test${sep}run-status${sep}title`);
});

test('removes .js extension', t => {
	t.is(prefixTitle(extensions, path.sep, 'run-status.js', 'title'), `run-status${sep}title`);
});

test('does not remove .js from middle of path', t => {
	t.is(prefixTitle(extensions, path.sep, 'run-.js-status.js', 'title'), `run-.js-status${sep}title`);
});

test('removes __tests__ from path', t => {
	t.is(prefixTitle(extensions, path.sep, path.normalize('backend/__tests__/run-status.js'), 'title'), `backend${sep}run-status${sep}title`);
});

test('removes .spec from file', t => {
	t.is(prefixTitle(extensions, path.sep, path.normalize('backend/run-status.spec.js'), 'title'), `backend${sep}run-status${sep}title`);
});

test('retains .spec elsewhere in path', t => {
	t.is(prefixTitle(extensions, path.sep, path.normalize('backend.spec/run-status.js'), 'title'), `backend.spec${sep}run-status${sep}title`);
});

test('removes .test from file', t => {
	t.is(prefixTitle(extensions, path.sep, path.normalize('backend/run-status.test.js'), 'title'), `backend${sep}run-status${sep}title`);
	t.is(prefixTitle(extensions, path.sep, path.normalize('backend/run-status.tests.js'), 'title'), `backend${sep}run-status.tests${sep}title`);
});

test('retains .test elsewhere in path', t => {
	t.is(prefixTitle(extensions, path.sep, path.normalize('backend.test/run-status.js'), 'title'), `backend.test${sep}run-status${sep}title`);
});

test('removes test- from file', t => {
	t.is(prefixTitle(extensions, path.sep, path.normalize('backend/test-run-status.js'), 'title'), `backend${sep}run-status${sep}title`);
});

test('retains test- elsewhere in file', t => {
	t.is(prefixTitle(extensions, path.sep, path.normalize('backend/normalize-test-case.js'), 'title'), `backend${sep}normalize-test-case${sep}title`);
	t.is(prefixTitle(extensions, path.sep, path.normalize('backend/test-normalize-test-case.js'), 'title'), `backend${sep}normalize-test-case${sep}title`);
});

test('retains test- elsewhere in path', t => {
	t.is(prefixTitle(extensions, path.sep, path.normalize('backend-test/run-status.js'), 'title'), `backend-test${sep}run-status${sep}title`);
});
