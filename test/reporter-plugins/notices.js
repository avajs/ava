import process from 'node:process';
import {PassThrough} from 'node:stream';

import test from '@ava/test';

import Notices from '../../lib/notices.js';
import ReporterHost from '../../lib/plugin-support/reporter-host.js';

async function setup(t, scenario, onNotice) {
	const stdout = new PassThrough();
	const stderr = new PassThrough();
	let output = '';
	let errors = '';
	stdout.on('data', chunk => {
		output += chunk;
	});
	stderr.on('data', chunk => {
		errors += chunk;
	});
	const host = new ReporterHost({
		plugins: [{namespace: 'sample', filename: new URL(`fixtures/plugin.js?scenario=${scenario}`, import.meta.url)}],
		projectDir: process.cwd(), colorLevel: 0, stdout, stderr, onNotice,
	});
	t.teardown(() => host.close());
	await host.negotiate();
	await host.configure({flags: {}, mode: {watch: false, debug: false}});
	return {host, output: () => output, errors: () => errors};
}

const end = {
	type: 'run-end', runId: 1, totals: {}, suggestedExitCode: 0, reason: 'completed',
};

test('plugins publish scoped notices during runs with trusted sources and stable identity', async t => {
	const notices = new Notices();
	notices.startRun(1);
	const published = [];
	notices.subscribe(event => {
		if (event.notice) {
			published.push(event.notice.message);
		}
	});
	const {host} = await setup(t, 'notices', notice => notices.publish(notice));
	host.publish({type: 'run-start', runId: 1, plan: {titlePrefixes: new Map()}});
	host.publish({type: 'event', runId: 1, event: {testFile: '/project/test.js'}});
	await host.finish(end);
	t.deepEqual(published, ['Startup notice', 'Waiting for service', 'Service ready', 'File notice']);
	const retained = notices.items.values().toArray();
	t.true(retained.every(notice => notice.source === 'sample'));
	t.is(retained.length, 3);
	t.deepEqual(retained[1].scope, {type: 'run', runId: 1});
	t.deepEqual(retained[2].scope, {type: 'file', runId: 1, testFile: '/project/test.js'});
	t.is(retained[2].level, 'error');
	notices.startRun(2);
	t.is(notices.items.size, 1);
});

test('notice-only plugins activate and flush without claiming stdout or observing tests', async t => {
	const {host, output, errors} = await setup(t, 'notice-only');
	await host.finish(end);
	t.false(host.claimsStdout);
	t.is(output(), '');
	t.true(errors().includes('sample: Notice-only plugin is ready'));
});

test('notices are kept out of a reporter plugin stdout stream', async t => {
	const {host, output, errors} = await setup(t, 'notices');
	host.publish({type: 'run-start', runId: 1, plan: {titlePrefixes: new Map()}});
	await host.finish(end);
	t.true(host.claimsStdout);
	t.false(output().includes('Waiting for service'));
	t.false(output().includes('Startup notice'));
	t.true(errors().includes('Waiting for service'));
	t.true(errors().includes('Startup notice'));
});

test('invalid plugin notices use the existing fatal protocol failure path', async t => {
	const {host} = await setup(t, 'invalid-notice');
	host.publish({type: 'run-start', runId: 1, plan: {titlePrefixes: new Map()}});
	await t.throwsAsync(host.failure, {message: /Plugin sample: Invalid notice/});
});
