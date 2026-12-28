import process from 'node:process';
import {isMainThread} from 'node:worker_threads';

import test from '../../../entrypoints/main.js';

test('execution context matches the selected isolation mode', t => {
	const isIsolated = process.env.EXPECT_ISOLATED === 'true';
	t.is(isMainThread, isIsolated);
	t.is(process.pid === Number(process.env.PARENT_PROCESS_ID), !isIsolated);
});
