import {pathToFileURL} from 'node:url';

import {test} from 'tap';

import {AssertionError} from '../lib/assertion-error.js';
import serializeError from '../lib/serialize-error.js';

const testFile = pathToFileURL('/project/test/example.js').toString();
const macroFile = pathToFileURL('/project/test/_macros.js').toString();

test('extracts source from assertionStack when testFile is present', t => {
	const error = new AssertionError('failed', {
		assertion: 't.is()',
		assertionStack: `Error\n    at helper (${macroFile}:2:4)\n    at ${testFile}:10:2`,
	});

	const serialized = serializeError(error, {
		testFile,
		fallbackStack: `Error\n    at ${testFile}:4:1`,
	});

	t.same(serialized.source, {
		isDependency: false,
		isWithinProject: true,
		file: testFile,
		line: 10,
	});
	t.end();
});

test('falls back to fallbackStack for AVA assertions when assertionStack lacks testFile', t => {
	const error = new AssertionError('failed', {
		assertion: 't.is()',
		assertionStack: `Error\n    at macro (${macroFile}:2:4)`,
	});

	const serialized = serializeError(error, {
		testFile,
		fallbackStack: `Error\n    at ${testFile}:4:1`,
	});

	t.same(serialized.source, {
		isDependency: false,
		isWithinProject: true,
		file: testFile,
		line: 4,
	});
	t.end();
});

test('does not fall back when assertion is absent or assertionStack is empty', t => {
	const noAssertion = new AssertionError('Assertion failed', {
		assertionStack: `Error\n    at ${macroFile}:2:4`,
	});
	const emptyStack = new AssertionError('Expected failure passed', {
		assertion: 't.fail()',
		assertionStack: '',
	});

	t.equal(serializeError(noAssertion, {
		testFile,
		fallbackStack: `Error\n    at ${testFile}:4:1`,
	}).source, null);
	t.equal(serializeError(emptyStack, {
		testFile,
		fallbackStack: `Error\n    at ${testFile}:4:1`,
	}).source, null);
	t.end();
});

test('falls back to fallbackStack for native errors and AggregateError when stack lacks testFile', t => {
	const nativeError = new Error('boom');
	nativeError.stack = `Error: boom\n    at macro (${macroFile}:6:8)`; // eslint-disable-line unicorn/no-error-property-assignment

	const serialized = serializeError(nativeError, {
		testFile,
		fallbackStack: `Error\n    at ${testFile}:12:1`,
	});

	t.same(serialized.source, {
		isDependency: false,
		isWithinProject: true,
		file: testFile,
		line: 12,
	});

	const aggregate = new AggregateError([nativeError], 'multiple');
	const serializedAggregate = serializeError(aggregate, {
		testFile,
		fallbackStack: `Error\n    at ${testFile}:12:1`,
	});

	t.same(serializedAggregate.errors[0].source, {
		isDependency: false,
		isWithinProject: true,
		file: testFile,
		line: 12,
	});
	t.end();
});

test('returns null source when neither error stack nor fallbackStack contains testFile', t => {
	const error = new AssertionError('failed', {
		assertion: 't.is()',
		assertionStack: `Error\n    at macro (${macroFile}:2:4)`,
	});

	const serialized = serializeError(error, {
		testFile,
		fallbackStack: `Error\n    at helper (${macroFile}:10:1)`,
	});

	t.equal(serialized.source, null);
	t.end();
});
