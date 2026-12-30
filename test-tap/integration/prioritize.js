import {test} from 'tap';

import {execCli} from '../helper/cli.js';

test('--prioritize runs only the tests for the given source files', t => {
	execCli(['--prioritize', 'src/foo.js'], {dirname: 'fixture/prioritize'}, (error, stdout) => {
		t.error(error);
		t.match(stdout, /foo passes/);
		t.notMatch(stdout, /bar passes/);
		t.match(stdout, /1 test passed/);
		t.end();
	});
});

test('--prioritize warns about missing counterparts and runs nothing', t => {
	execCli(['--prioritize', 'src/nope.js'], {dirname: 'fixture/prioritize'}, (error, stdout, stderr) => {
		t.equal(error.code, 1);
		t.match(stdout, /No test file found for src\/nope\.js \(expected src\/nope\.test\.js\), skipping it\./);
		t.match(stderr, /No test files found for the given source files\./);
		t.notMatch(stdout, /foo passes/);
		t.notMatch(stdout, /bar passes/);
		t.end();
	});
});

test('--prioritize runs the tests it can find and skips the rest', t => {
	execCli(['--prioritize', 'src/foo.js', '--prioritize', 'src/nope.js'], {dirname: 'fixture/prioritize'}, (error, stdout) => {
		t.error(error);
		t.match(stdout, /No test file found for src\/nope\.js \(expected src\/nope\.test\.js\), skipping it\./);
		t.match(stdout, /foo passes/);
		t.notMatch(stdout, /bar passes/);
		t.match(stdout, /1 test passed/);
		t.end();
	});
});

test('--prioritize cannot be combined with test file patterns', t => {
	execCli(['--prioritize', 'src/foo.js', 'bar.test.js'], {dirname: 'fixture/prioritize'}, (error, stdout, stderr) => {
		t.ok(error);
		t.match(stderr, /The --prioritize flag cannot be combined with test file patterns\./);
		t.end();
	});
});
