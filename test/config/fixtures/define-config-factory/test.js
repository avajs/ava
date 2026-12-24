import process from 'node:process';

import test from 'ava';

test('receives the project directory', t => {
	t.is(process.env.AVA_PROJECT_DIR, import.meta.dirname);
});
