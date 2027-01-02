import {setTimeout as delay} from 'node:timers/promises';
import {stripVTControlCharacters} from 'node:util';

import {test, withFixture} from './helpers/watch.js';

test('retains and navigates results from files not rerun', withFixture('filter-files'), async (t, fixture) => {
	await fixture.watch({
		async 1({process}) {
			process.stdin.write('p\u{15}**/test1.*\r');
		},
		async 2({process}) {
			await delay(200);
			process.stdin.write('o');
			await delay(200);
			process.stdin.write('q');
			const {stdout} = await process;
			t.regex(stripVTControlCharacters(stdout), /test2\.test\.js.*stale/);
			t.regex(stdout, /harry/);
			t.regex(stdout, /Test failed via/);
			this.done();
		},
	});
});

test('marks unselected tests stale after a title-filtered rerun', withFixture('filter-files'), async (t, fixture) => {
	await fixture.watch({
		async 1({process}) {
			process.stdin.write('t\u{15}alice\r');
		},
		async 2({process}) {
			await delay(200);
			process.stdin.write('o');
			await delay(200);
			process.stdin.write('q');
			const {stdout} = await process;
			const text = stripVTControlCharacters(stdout);
			t.regex(text, /test1\.test\.js.*partial/);
			t.regex(text, /david.*stale/);
			this.done();
		},
	});
});
