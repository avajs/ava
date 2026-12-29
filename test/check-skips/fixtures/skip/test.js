import test from 'ava';

test('passing', t => {
	t.pass();
});

test.skip('skipped', t => {
	t.pass();
});
