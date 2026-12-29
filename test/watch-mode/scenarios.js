import {setTimeout as delay} from 'node:timers/promises';

import {serial, withFixture} from './helpers/watch.js';

serial('waits for changes', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async 1() {
			await this.assertIdle();
			this.done();
		},
	});
});

serial('waits for the configured idle period after the last change', withFixture('basic'), async (t, fixture) => {
	t.timeout(30_000);
	await fixture.write('ava.config.js', 'export default {watchMode: {fsIdle: "3s"}};');

	await fixture.watch({
		async 1({stats}) {
			await this.touch('source.js');
			await delay(1000);
			const lastChange = performance.now();
			await this.touch('test.js');
			return {lastChange, passed: stats.passed};
		},
		async 2({stats}, {lastChange, passed}) {
			t.deepEqual(stats.passed, passed);
			t.true(performance.now() - lastChange >= 3000);
			this.done();
		},
	});
});

for (const fsIdle of ['invalid', '0ms', 500]) {
	serial(`rejects watchMode.fsIdle set to ${JSON.stringify(fsIdle)}`, withFixture('basic'), async (t, fixture) => {
		await fixture.write('ava.config.js', `export default {watchMode: {fsIdle: ${JSON.stringify(fsIdle)}}};`);
		const error = await t.throwsAsync(fixture.run().next());
		t.regex(error.stderr, /watchMode\.fsIdle/);
	});
}

serial('watcher can be configured to ignore files', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async 1() {
			await this.assertIdle(async () => {
				await this.touch('ignored-by-watcher.js');
			});
			this.done();
		},
	});
});

serial('new, empty directories are ignored', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async 1() {
			await this.assertIdle(async () => {
				await this.mkdir('empty-directory');
			});
			this.done();
		},
	});
});

serial('runs test files that depend on the changed file', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async 1() {
			await this.touch('source.js');
		},
		async 2({stats}) {
			t.deepEqual(stats.passed, [{file: 'source.test.js', title: 'source'}]);
			this.done();
		},
	});
});

serial('runs all test files if a file is changed that is not depended on', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async 1({stats}) {
			await this.touch('not-depended-on.js');
			return stats.passed;
		},
		async 2({stats}, previousPassed) {
			t.deepEqual(stats.passed, previousPassed);
			this.done();
		},
	});
});

serial('runs all test files if a new file is added', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async 1({stats}) {
			await this.write('new-file.js');
			return stats.passed;
		},
		async 2({stats}, previousPassed) {
			t.deepEqual(stats.passed, previousPassed);
			this.done();
		},
	});
});

serial('does not run deleted test file, even if source it previously depended on is changed', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async 1() {
			await this.assertIdle(async () => {
				await this.rm('source.test.js');
				await this.touch('source.js');
			});
			this.done();
		},
	});
});

serial('runs test file when source it depends on is deleted', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async 1() {
			await this.rm('source.js');
		},
		async 2({stats}) {
			t.is(stats.passed.length, 0);
			t.is(stats.uncaughtExceptions.length, 1);
			t.regex(stats.uncaughtExceptions[0].message, /Cannot find module.+source\.js.+imported from.+source\.test\.js/);
			this.done();
		},
	});
});

serial('filters test files', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async 1({stats}) {
			t.false(stats.passed.some(({file}) => file === 'test.js'));
			await this.assertIdle(async () => {
				await this.touch('test.js');
			});
			this.done();
		},
	}, ['source.test.js']);
});
