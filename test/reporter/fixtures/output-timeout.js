import test, {createOutputStream} from '../../../entrypoints/main.js';

const output = createOutputStream('timeout');

test('times out', t => {
	t.teardown(() => {
		output.write('teardown output\n');
	});
	t.timeout(20);
	return new Promise(() => {});
});
