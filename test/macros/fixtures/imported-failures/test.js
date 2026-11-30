import test from 'ava';

import {asyncFailingMacro, failingMacro, failingObjectMacro} from './_macros.js';

test('function macro failure', failingMacro, 1, 2, 4);

test(failingObjectMacro, 2, 3, 6);

test('async macro failure', asyncFailingMacro, 3, 4, 8);
