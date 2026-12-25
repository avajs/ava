import test from 'ava';

import {register} from './_register.js';

register(test);
test('other', t => t.pass());
