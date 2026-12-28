import test from '../../../entrypoints/main.js';

test('literal * ? [title]', t => {
	t.pass();
});

test('literal other ? [title]', t => {
	t.pass();
});

test.todo('todo *');
test.todo('todo other');
