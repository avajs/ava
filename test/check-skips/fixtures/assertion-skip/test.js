import test from 'ava';

test('passing', t => {
	t.pass();
});

test('skipped assertion', t => {
	t.is.skip(1, 1);
});
