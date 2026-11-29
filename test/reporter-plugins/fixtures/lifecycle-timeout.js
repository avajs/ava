import process from 'node:process';
import {setTimeout} from 'node:timers/promises';

import test from '../../../entrypoints/main.js';

const wait = () => setTimeout(60_000);

switch (process.env.PLUGIN_TEST_PHASE) {
	case 'before-tests': {
		await wait();
		break;
	}

	case 'postcondition': {
		test.after(wait);
		break;
	}

	case 'teardown': {
		test.before(t => t.teardown(wait));
		break;
	}

	default: {
		break;
	}
}

test('passes', async t => {
	if (process.env.PLUGIN_TEST_PHASE === 'test') {
		await wait();
	}

	t.pass();
});
