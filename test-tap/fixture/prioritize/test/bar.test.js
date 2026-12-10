import test from '../../../../entrypoints/main.js';
import {bar} from '../src/bar.js';

test('bar passes', t => {
	t.is(bar, 'bar');
});
