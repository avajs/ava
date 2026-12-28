import {performance} from 'node:perf_hooks';
import process from 'node:process';
import {fileURLToPath} from 'node:url';

import Api from '../../../lib/api.js';

const file = fileURLToPath(new URL('tests.js', import.meta.url));
const api = new Api({
	projectDir: fileURLToPath(new URL('../../..', import.meta.url)),
	chalkOptions: {level: 0},
	experiments: {},
	globs: {extensions: ['js'], filePatterns: ['test/debug/fixtures/tests.js']},
	workerThreads: false,
	nodeArguments: [],
});
api.on('run', ({data: {status}}) => {
	status.on('stateChange', ({data}) => {
		if (data.type === 'debug-listening') {
			api.abort();
		}
	});
});
await api.run({files: [file], runtimeOptions: {debug: {port: 0, gatewayPort: 0}}});
const completed = performance.now();
process.once('beforeExit', () => {
	console.log(performance.now() - completed);
});
