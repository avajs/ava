import {promises as fs} from 'node:fs';
import path from 'node:path';

import test from '@ava/test';

import {resolveFixtureDirectory, fixture} from '../helpers/exec.js';
import {withTemporaryFixture} from '../helpers/with-temporary-fixture.js';

import {beforeAndAfter} from './helpers/macros.js';

test.serial('First run generates a .snap and a .md', async t => {
	await withTemporaryFixture(resolveFixtureDirectory('first-run'), async cwd => {
		const env = {
			AVA_FORCE_CI: 'not-ci',
		};

		await fixture([], {cwd, env});

		const snapPath = path.join(cwd, 'test.js.snap');
		const mdPath = path.join(cwd, 'test.js.md');
		const [, report] = await Promise.all([
			t.notThrowsAsync(fs.access(snapPath)),
			fs.readFile(mdPath, 'utf8'),
		]);
		t.snapshot(report, 'snapshot report');
	});
});

test.serial('snapshotDir can select a directory per test file', async t => {
	await withTemporaryFixture(resolveFixtureDirectory('first-run'), async cwd => {
		await fs.mkdir(path.join(cwd, 'test'));
		await fs.copyFile(path.join(cwd, 'test.js'), path.join(cwd, 'test', 'other.js'));
		await fs.writeFile(path.join(cwd, 'ava.config.mjs'), 'export default {snapshotDir: file => new URL("./custom/", file)};');

		await fixture([], {cwd, env: {AVA_FORCE_CI: 'not-ci'}});

		await t.notThrowsAsync(fs.access(path.join(cwd, 'custom', 'test.js.snap')));
		await t.notThrowsAsync(fs.access(path.join(cwd, 'custom', 'test.js.md')));
		await t.notThrowsAsync(fs.access(path.join(cwd, 'test', 'custom', 'other.js.snap')));
		await t.notThrowsAsync(fs.access(path.join(cwd, 'test', 'custom', 'other.js.md')));
	});
});

test.serial('snapshotDir must return a file URL', async t => {
	await withTemporaryFixture(resolveFixtureDirectory('first-run'), async cwd => {
		await fs.writeFile(path.join(cwd, 'ava.config.mjs'), 'export default {snapshotDir: () => new URL("https://example.com/")};');

		const error = await t.throwsAsync(fixture([], {cwd}));
		t.regex(error.stderr, /snapshotDir.*must return a file URL/);
	});
});

test.serial(
	'Adding more snapshots to a test adds them to the .snap and .md',
	beforeAndAfter,
	{
		cwd: resolveFixtureDirectory('adding-snapshots'),
		expectChanged: true,
	},
);

test.serial(
	'Adding a test with snapshots adds them to the .snap and .md',
	beforeAndAfter,
	{
		cwd: resolveFixtureDirectory('adding-test'),
		expectChanged: true,
	},
);

test.serial(
	'Changing a test\'s title adds a new block, puts the old block at the end',
	beforeAndAfter,
	{
		cwd: resolveFixtureDirectory('changing-title'),
		expectChanged: true,
	},
);

test.serial(
	'Adding skipped snapshots followed by unskipped snapshots records blanks',
	beforeAndAfter,
	{
		cwd: resolveFixtureDirectory('adding-skipped-snapshots'),
		expectChanged: true,
	},
);

test.serial(
	'Filling in blanks doesn\'t require --update-snapshots',
	beforeAndAfter,
	{
		cwd: resolveFixtureDirectory('filling-in-blanks'),
		expectChanged: true,
	},
);
