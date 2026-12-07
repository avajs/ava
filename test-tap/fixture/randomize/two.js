import fs from 'node:fs';

import test from '../../../entrypoints/main.js';

const record = entry => {
	fs.appendFileSync(new URL('order.log', import.meta.url), entry + '\n');
};

test.serial('two serial 1', t => {
	record('two serial 1');
	t.pass();
});

test.serial('two serial 2', t => {
	record('two serial 2');
	t.pass();
});

for (let index = 1; index <= 6; index++) {
	test(`two concurrent ${index}`, t => {
		record(`two concurrent ${index}`);
		t.pass();
	});
}
