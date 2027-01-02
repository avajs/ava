import test from '../../../entrypoints/main.js';

test.serial('started test', () => {
	setInterval(() => {}, 1000);
	return new Promise(() => {});
});
test.serial('queued test', t => t.pass());
