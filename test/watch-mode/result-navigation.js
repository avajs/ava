import {setTimeout as delay} from 'node:timers/promises';

import {test, withFixture} from './helpers/watch.js';

test('retains and navigates results from files not rerun', withFixture('filter-files'), async (t, fixture) => {
	await fixture.watch({
		async 1({process}) {
			process.stdin.write('g\n**/test1.*\n');
		},
		async 2({process}) {
			await delay(200);
			process.stdin.write('p\n/harry\nn\n');
			await delay(200);
			process.nodeChildProcess.send('abort-watcher');
			const {stdout} = await process;
			t.regex(stdout, /test2\.test\.js \[stale\]/);
			t.regex(stdout, /harry/);
			t.regex(stdout, /Test failed via/);
			this.done();
		},
	});
});

test('marks unselected tests stale after a title-filtered rerun', withFixture('filter-files'), async (t, fixture) => {
	await fixture.watch({
		async 1({process}) {
			process.stdin.write('m\nalice\n');
		},
		async 2({process}) {
			await delay(200);
			process.stdin.write('p\n');
			await delay(200);
			process.nodeChildProcess.send('abort-watcher');
			const {stdout} = await process;
			t.regex(stdout, /test1\.test\.js \[partial\]/);
			t.regex(stdout, /david \[stale\]/);
			this.done();
		},
	});
});
