import fs from 'node:fs';

import test from '../../../entrypoints/main.js';

const record = entry => {
	fs.appendFileSync(new URL('order.log', import.meta.url), entry + '\n');
};

test.serial('three serial 1', t => {
	record('three serial 1');
	t.pass();
});

test.serial('three serial 2', t => {
	record('three serial 2');
	t.pass();
});

for (let index = 1; index <= 6; index++) {
	test(`three concurrent ${index}`, t => {
		record(`three concurrent ${index}`);
		t.pass();
	});
}
