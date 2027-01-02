/* eslint-disable unicorn/no-global-object-property-assignment -- Inspector assertions observe execution order. */
import test from '../../../entrypoints/main.js';

test.beforeEach(() => {
	globalThis.__avaDebugBeforeEach = true;
	console.error('before each');
});

const selected = t => {
	globalThis.__avaDebugTargetRan = true;
	console.error('ordinary target');
	t.pass();
};

test('ordinary target', selected);
test('bound target', selected.bind(null));
test('proxy target', new Proxy(selected, {
	apply(target, receiver, args) {
		return Reflect.apply(target, receiver, args);
	},
}));

const macro = (t, value) => {
	globalThis.__avaDebugTargetRan = true;
	console.error(`macro ${value}`);
	t.pass();
};

test('other macro', macro, 'other');
test('selected macro', macro, 'selected');

const asyncTarget = async t => {
	globalThis.__avaDebugTargetRan = true;
	await Promise.resolve();
	t.pass();
};

test('async target', asyncTarget);

const recursive = (t, depth = 0) => {
	globalThis.__avaDebugTargetRan = true;
	if (depth === 0) {
		recursive(t, 1);
	} else {
		t.pass();
	}
};

test('recursive target', recursive);
