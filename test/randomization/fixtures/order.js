import fs from 'node:fs';

import test from 'ava';

const orderFile = new URL('order.txt', import.meta.url);

const record = title => {
	fs.appendFileSync(orderFile, `${title}\n`);
};

test.before(() => {
	fs.rmSync(orderFile, {force: true});
});

for (const title of ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']) {
	test(title, t => {
		record(title);
		t.pass();
	});
}

test.serial('serial one', t => {
	record('serial one');
	t.pass();
});

test.serial('serial two', t => {
	record('serial two');
	t.pass();
});
