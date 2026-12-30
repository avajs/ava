import test from '../../../../entrypoints/main.js';
import {foo} from '../src/foo.js';

test('foo passes', t => {
	t.is(foo, 'foo');
});
