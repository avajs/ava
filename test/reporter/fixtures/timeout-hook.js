import test from '../../../entrypoints/main.js';

test.before('finished setup', t => t.pass());
test.before('started setup', () => {
	setInterval(() => {}, 1000);
	return new Promise(() => {});
});
test('queued behind setup', t => t.pass());
