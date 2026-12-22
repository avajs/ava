import fs from 'node:fs';

import test from '../../../entrypoints/main.js';

const record = entry => {
	fs.appendFileSync(new URL('order.log', import.meta.url), entry + '\n');
};

test.serial('one serial 1', t => {
	record('one serial 1');
	t.pass();
});

test.serial('one serial 2', t => {
	record('one serial 2');
	t.pass();
});

for (let index = 1; index <= 6; index++) {
	test(`one concurrent ${index}`, t => {
		record(`one concurrent ${index}`);
		t.pass();
	});
}
