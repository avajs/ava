import test from 'ava';

import {failingHookMacro} from './_macros.js';

test.beforeEach(failingHookMacro);

test('skipped because hook fails', t => {
	t.pass();
});
