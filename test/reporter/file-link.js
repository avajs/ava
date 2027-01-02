import path from 'node:path';
import process from 'node:process';
import {pathToFileURL} from 'node:url';
import {stripVTControlCharacters} from 'node:util';

import test from '@ava/test';
import cliTruncate from 'cli-truncate';

import {
	configureEditorUrl,
	fileLink,
	linkStackLine,
	safePath,
	stackFrame,
} from '../../lib/reporter/file-link.js';
import {formatNotice} from '../../lib/reporter/notices.js';

test.serial('links absolute paths only on supported terminals, even without color', t => {
	const previous = process.env.FORCE_HYPERLINK;
	process.env.FORCE_HYPERLINK = '1';
	t.teardown(() => {
		if (previous === undefined) {
			delete process.env.FORCE_HYPERLINK;
		} else {
			process.env.FORCE_HYPERLINK = previous;
		}
	});

	const file = path.resolve('test with # and spaces.js');
	const tty = {isTTY: true};
	const url = pathToFileURL(file).href;
	const linked = fileLink(file, 'test with # and spaces.js', tty);
	t.is(linked, `\u{1B}]8;;${url}\u{1B}\\test with # and spaces.js\u{1B}]8;;\u{1B}\\`);
	t.is(stripVTControlCharacters(linked), 'test with # and spaces.js');
	t.is(fileLink(file, 'name', {isTTY: false}), 'name');
	t.is(fileLink('relative.js', 'name', tty), 'name');
	const remote = 'file://remote.invalid/path';
	t.is(fileLink(remote, 'name', tty), process.platform === 'win32'
		? `\u{1B}]8;;${remote}\u{1B}\\name\u{1B}]8;;\u{1B}\\`
		: 'name');
	t.is(fileLink('file:///invalid%path', 'name', tty), 'name');
	t.is(safePath('file\u{1B}[2J\u{7}name'), 'filename');

	const truncated = cliTruncate(linked, 5);
	t.true(truncated.includes('\u{1B}]8;;\u{1B}\\'));
	t.is(stripVTControlCharacters(truncated), 'test…');

	const stack = `  at test (${url}:12:3)`;
	t.true(linkStackLine(stack, tty).includes(`\u{1B}]8;;${url}\u{1B}\\${url}:12:3`));
	t.is(linkStackLine(stack, {isTTY: false}), stack);
	const relative = '  at test (test with # and spaces.js:12:3)';
	const relativeLink = linkStackLine(relative, tty, stack);
	t.true(relativeLink.includes(`\u{1B}]8;;${url}\u{1B}\\test with # and spaces.js:12:3`));
	t.is(stripVTControlCharacters(relativeLink), relative);
	t.is(linkStackLine(relative, {isTTY: false}, stack), relative);
	t.is(stackFrame(`at ${file}:12:3`).label, `${file}:12:3`);
	const otherUrl = pathToFileURL(path.resolve('other.js')).href;
	t.is(linkStackLine(relative, tty, `at ${otherUrl}:12:3`), relative);
	t.is(stackFrame('at node:internal/timers:12:3'), undefined);
	const notice = {
		id: 'config', source: 'ava', level: 'info', message: `Config: ${file}`,
		locations: [file], scope: {type: 'file', runId: 1, testFile: file},
	};
	const formatted = formatNotice(notice, path.dirname(file), tty);
	t.is(formatted.split('\u{1B}]8;;file:').length - 1, 2);
	t.false(formatNotice(notice, path.dirname(file), {isTTY: false}).includes('\u{1B}]'));
	process.env.FORCE_HYPERLINK = '0';
	t.is(fileLink(file, 'name', tty), 'name');
});

test.serial('editor templates encode paths and preserve known line and column locations', t => {
	const previous = process.env.FORCE_HYPERLINK;
	process.env.FORCE_HYPERLINK = '1';
	t.teardown(() => {
		configureEditorUrl(undefined);
		if (previous === undefined) {
			delete process.env.FORCE_HYPERLINK;
		} else {
			process.env.FORCE_HYPERLINK = previous;
		}
	});
	const notices = [];
	const file = path.resolve('test # with spaces.js');
	const url = pathToFileURL(file);
	const stream = {isTTY: true};
	const publish = message => {
		notices.push(message);
	};

	configureEditorUrl('\u{1B}[31mvscode://file{file}:{line}:{column}\u{1B}[0m\u{7}', publish);
	const linked = fileLink(file, 'source', stream, {line: 12, column: 3});
	t.true(linked.includes(`vscode://file${url.pathname}:12:3`));
	t.true(fileLink(file, 'source', stream).includes(`vscode://file${url.pathname}:1:1`));
	t.true(linkStackLine(`at ${url.href}:42:7`, stream).includes(`${url.pathname}:42:7`));
	const relative = 'at test # with spaces.js:42:7';
	t.true(linkStackLine(relative, stream, `at ${url.href}:42:7`).includes(`${url.pathname}:42:7`));
	t.is(fileLink(file, 'source', {isTTY: false}), 'source');
	configureEditorUrl('txmt://open?url={url}&line={line}&column={column}', publish);
	t.true(fileLink(file, 'source', stream).includes(`url=${encodeURIComponent(url.href)}&line=1&column=1`));
	t.deepEqual(notices, []);
});

test.serial('invalid editor templates are ignored with a notice rather than throwing', t => {
	const previous = process.env.FORCE_HYPERLINK;
	process.env.FORCE_HYPERLINK = '1';
	t.teardown(() => {
		configureEditorUrl(undefined);
		if (previous === undefined) {
			delete process.env.FORCE_HYPERLINK;
		} else {
			process.env.FORCE_HYPERLINK = previous;
		}
	});
	const file = path.resolve('test.js');
	const notices = [];
	for (const template of [
		'',
		'/relative/{file}',
		'vscode://file/no-placeholder',
		'http://[invalid/{file}',
		'vscode://file{file}?unknown={other}',
		...['javascript', 'vbscript', 'data', 'blob', 'about', 'mailto', 'tel', 'sms'].map(protocol => protocol + ':{file}'),
	]) {
		const count = notices.length;
		t.notThrows(() => configureEditorUrl(template, message => {
			notices.push(message);
		}));
		t.is(notices.length, count + 1);
		t.true(fileLink(file, 'test', {isTTY: true}).includes(pathToFileURL(file).href));
	}

	t.true(notices.every(message => message.startsWith('Ignoring AVA_EDITOR_URL:')));
});

