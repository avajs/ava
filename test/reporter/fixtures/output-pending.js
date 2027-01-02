import test, {createOutputStream} from '../../../entrypoints/main.js';

const output = createOutputStream('pending');

test('does not finish', () => {
	output.write('pending output\n');
	return new Promise(() => {});
});
