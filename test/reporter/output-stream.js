import {once} from 'node:events';

import test from '@ava/test';

import {createOutputStream, runWithOutputContext} from '../../lib/worker/output-stream.js';
import {refs} from '../../lib/worker/state.js';

test.serial('captures the writer context before corked writes are flushed', async t => {
	const events = [];
	const previous = refs.outputHandler;
	refs.outputHandler = event => {
		events.push(event);
	};

	t.teardown(() => {
		refs.outputHandler = previous;
	});

	const stream = createOutputStream('shared');
	stream.cork();
	runWithOutputContext({type: 'test', title: 'first'}, () => stream.write('one'));
	runWithOutputContext({type: 'test', title: 'second'}, () => stream.write('two'));
	runWithOutputContext({type: 'hook', title: 'after', id: 1}, () => stream.end('three'));
	await once(stream, 'finish');
	t.deepEqual(events.map(({context, chunk}) => [context.title, chunk.toString()]), [
		['first', 'one'],
		['second', 'two'],
		['after', 'three'],
	]);
});

test('rejects invalid labels', t => {
	t.throws(() => createOutputStream(''), {instanceOf: TypeError});
	t.throws(() => createOutputStream(1), {instanceOf: TypeError});
});

test.serial('end captures its caller context and invokes its callback once', async t => {
	const events = [];
	const previous = refs.outputHandler;
	refs.outputHandler = event => {
		events.push(event);
	};

	t.teardown(() => {
		refs.outputHandler = previous;
	});

	const stream = createOutputStream('shared');
	let callbacks = 0;
	runWithOutputContext({type: 'test', title: 'owner'}, () => {
		stream.end('last', () => {
			callbacks++;
		});
	});
	await once(stream, 'close');
	t.is(callbacks, 1);
	t.is(events[0].context.title, 'owner');
	t.is(events[0].chunk.toString(), 'last');
});
