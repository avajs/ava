export function register(test) {
	// eslint-disable-next-line unicorn/no-for-each -- Exercise a native stack frame without a filename.
	['one', 'two'].forEach(name => test(name, t => t.pass()));
}
