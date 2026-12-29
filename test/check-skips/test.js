import test from '@ava/test';

import {fixture, resolveFixtureDirectory} from '../helpers/exec.js';

const run = (dir, args = [], env = {}) => fixture(args, {
	cwd: resolveFixtureDirectory(dir),
	env,
});

test('guard fails a run with a skipped test when --check-skips is passed', async t => {
	const result = await t.throwsAsync(run('skip', ['--check-skips'], {AVA_FORCE_CI: 'not-ci'}));
	t.is(result.exitCode, 1);
});

test('guard fails a run with an exclusive test when --check-skips is passed', async t => {
	const result = await t.throwsAsync(run('only', ['--check-skips'], {AVA_FORCE_CI: 'not-ci'}));
	t.is(result.exitCode, 1);
});

test('guard fails a run with a skipped assertion when --check-skips is passed', async t => {
	const result = await t.throwsAsync(run('assertion-skip', ['--check-skips'], {AVA_FORCE_CI: 'not-ci'}));
	t.is(result.exitCode, 1);
});

test('guard is off by default outside CI', async t => {
	await t.notThrowsAsync(run('skip', [], {AVA_FORCE_CI: 'not-ci'}));
	await t.notThrowsAsync(run('only', [], {AVA_FORCE_CI: 'not-ci'}));
});

test('config checkSkips false overrides the CI default', async t => {
	await t.notThrowsAsync(run('with-config-off', [], {AVA_FORCE_CI: 'ci'}));
});

test('--no-check-skips overrides the CI default', async t => {
	await t.notThrowsAsync(run('skip', ['--no-check-skips'], {AVA_FORCE_CI: 'ci'}));
});

test('guard is on by default in CI', async t => {
	const result = await t.throwsAsync(run('skip', [], {AVA_FORCE_CI: 'ci'}));
	t.is(result.exitCode, 1);
});

test('clean run passes in CI', async t => {
	await t.notThrowsAsync(run('clean', [], {AVA_FORCE_CI: 'ci'}));
});

test('config checkSkips true enables the guard outside CI', async t => {
	const result = await t.throwsAsync(run('with-config-on', [], {AVA_FORCE_CI: 'not-ci'}));
	t.is(result.exitCode, 1);
});

test('clean run passes with --check-skips', async t => {
	await t.notThrowsAsync(run('clean', ['--check-skips'], {AVA_FORCE_CI: 'not-ci'}));
});
