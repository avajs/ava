import {once} from 'node:events';
import {platform} from 'node:process';
import {stripVTControlCharacters} from 'node:util';

import {test, withFixture} from './helpers/watch.js';

test('prints results and interactive controls', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async else({process}) {
			process.stdin.write('q');
			const {stdout} = await process;
			const text = stripVTControlCharacters(stdout);
			t.regex(text, /AVA Results/);
			t.regex(text, /\d+ passed/);
			t.regex(text, /q quit/);
			t.notRegex(text, /Type `g` followed by enter/);
			this.done();
		},
	});
});

test('shows watch diagnostics only in the monitoring panel', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async else({process}) {
			let output = '';
			const signal = AbortSignal.timeout(5000);
			process.stdin.write('s');
			while (!output.includes('Watching for changes')) {
				const [chunk] = await once(process.stdout, 'data', {signal}); // eslint-disable-line no-await-in-loop
				output += chunk;
			}

			process.stdin.write('q');
			const {stderr} = await process;
			t.notRegex(stderr, /ava:watcher/);
			this.done();
		},
	}, [], {env: {DEBUG: 'ava:watcher'}});
});

test('ctrl+c interrupts', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async else({process}) {
			this.done();

			process.nodeChildProcess.kill('SIGINT');
			const {stdout} = await t.throwsAsync(process);
			const result = await t.try(tt => {
				tt.regex(stdout, /Resume with:/);
			});
			if (platform === 'win32' && !result.passed) {
				result.discard();
				t.pass('Most likely on Windows we did not capture stdout when the process was killed');
			} else {
				result.commit();
			}
		},
	});
});

test('can rerun tests', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async 1(result) {
			result.process.stdin.write('r');
			const {selectedTestCount, passed} = result.stats;
			return {selectedTestCount, passed};
		},

		async 2(result, statsSubset) {
			result.process.stdin.write('r');
			t.like(result.stats, statsSubset);
			return statsSubset;
		},

		async 3(result, statsSubset) {
			t.like(result.stats, statsSubset);
			this.done();
		},
	});
});

test('can update snapshots', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async 1({process}) {
			process.stdin.write('u\r');
			const {mtimeMs} = await this.stat('test.js.snap');
			return mtimeMs;
		},

		async 2({process}, previousMtimeMs) {
			process.stdin.write('u\r');
			const {mtimeMs} = await this.stat('test.js.snap');
			t.true(mtimeMs > previousMtimeMs);
			return mtimeMs;
		},

		async 3(_, previousMtimeMs) {
			const {mtimeMs} = await this.stat('test.js.snap');
			t.true(mtimeMs > previousMtimeMs);
			this.done();
		},
	});
});
