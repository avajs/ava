import fs from 'node:fs';

import test from 'ava';

const record = entry => {
	fs.appendFileSync(new URL('order.log', import.meta.url), entry + '\n');
};

test.serial('a serial 1', t => {
	record('a serial 1');
	t.pass();
});

test.serial('a serial 2', t => {
	record('a serial 2');
	t.pass();
});

for (let index = 1; index <= 6; index++) {
	test(`a concurrent ${index}`, t => {
		record(`a concurrent ${index}`);
		t.pass();
	});
}
