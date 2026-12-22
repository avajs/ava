import fs from 'node:fs';

import test from 'ava';

const record = entry => {
	fs.appendFileSync(new URL('order.log', import.meta.url), entry + '\n');
};

test.serial('c serial 1', t => {
	record('c serial 1');
	t.pass();
});

test.serial('c serial 2', t => {
	record('c serial 2');
	t.pass();
});

for (let index = 1; index <= 6; index++) {
	test(`c concurrent ${index}`, t => {
		record(`c concurrent ${index}`);
		t.pass();
	});
}
