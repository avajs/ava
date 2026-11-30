import process from 'node:process';

import test from '../../../entrypoints/main.js';

const exit = () => {
	process.exit(0); // eslint-disable-line unicorn/no-process-exit
};

if (process.env.PLUGIN_TEST_PHASE === 'teardown') {
	test.before(t => t.teardown(exit));
} else {
	test.after(exit);
}

test('passes', t => t.pass());
