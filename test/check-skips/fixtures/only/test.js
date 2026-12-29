import test from 'ava';

test('passing', t => {
	t.pass();
});

test.only('exclusive', t => {
	t.pass();
});
