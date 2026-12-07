import fs from 'node:fs';

import test from 'ava';

const record = entry => {
	fs.appendFileSync(new URL('order.log', import.meta.url), entry + '\n');
};

test.serial('b serial 1', t => {
	record('b serial 1');
	t.pass();
});

test.serial('b serial 2', t => {
	record('b serial 2');
	t.pass();
});

for (let index = 1; index <= 6; index++) {
	test(`b concurrent ${index}`, t => {
		record(`b concurrent ${index}`);
		t.pass();
	});
}
