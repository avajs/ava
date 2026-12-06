import {serial, withFixture} from './helpers/watch.js';

serial('related command retains its selected test set across dependency changes', withFixture('basic'), async (t, fixture) => {
	await fixture.watch({
		async 1({stats}) {
			t.deepEqual(stats.passed, [{file: 'source.test.js', title: 'source'}]);
			await this.assertIdle(async () => {
				await this.touch('not-depended-on.js');
			});
			await this.touch('source.js');
			t.timeout(30_000);
		},
		async 2({stats}) {
			t.deepEqual(stats.passed, [{file: 'source.test.js', title: 'source'}]);
			this.done();
		},
	}, ['related', 'source.js']);
});
