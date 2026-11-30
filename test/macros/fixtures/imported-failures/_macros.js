import test from 'ava';

export function failingMacro(t, a, b, expected) {
	t.is(a + b, expected);
}

export const failingObjectMacro = test.macro({
	exec(t, a, b, expected) {
		t.is(a + b, expected);
	},
	title(provided, a, b, expected) {
		return provided ?? `${a} + ${b} = ${expected}`;
	},
});

export async function asyncFailingMacro(t, a, b, expected) {
	await Promise.resolve();
	t.is(a + b, expected);
}

export function failingHookMacro(t) {
	t.fail('hook macro failed');
}
