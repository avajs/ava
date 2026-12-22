import fs from 'node:fs';

import test from 'ava';

const record = entry => {
	fs.appendFileSync(new URL('order.log', import.meta.url), entry + '\n');
};

test.serial('d serial 1', t => {
	record('d serial 1');
	t.pass();
});

test.serial('d serial 2', t => {
	record('d serial 2');
	t.pass();
});

for (let index = 1; index <= 6; index++) {
	test(`d concurrent ${index}`, t => {
		record(`d concurrent ${index}`);
		t.pass();
	});
}
