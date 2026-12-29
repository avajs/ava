import fs from 'node:fs';

import test from '../../../entrypoints/main.js';

const record = entry => {
	fs.appendFileSync(new URL('order.log', import.meta.url), entry + '\n');
};

test.serial('four serial 1', t => {
	record('four serial 1');
	t.pass();
});

test.serial('four serial 2', t => {
	record('four serial 2');
	t.pass();
});

for (let index = 1; index <= 6; index++) {
	test(`four concurrent ${index}`, t => {
		record(`four concurrent ${index}`);
		t.pass();
	});
}
