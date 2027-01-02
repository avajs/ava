import {AsyncLocalStorage} from 'node:async_hooks';
import {Writable} from 'node:stream';

import {refs} from './state.js';

const outputContext = new AsyncLocalStorage();

export function runWithOutputContext(context, fn) {
	return outputContext.run(context, fn);
}

export function getOutputContext() {
	return outputContext.getStore();
}

class OutputStream extends Writable {
	#contexts = [];
	#label;

	constructor(label) {
		super();
		this.#label = label;
	}

	write(chunk, encoding, callback) {
		this.#contexts.push(outputContext.getStore());
		try {
			return super.write(chunk, encoding, callback);
		} catch (error) {
			this.#contexts.pop();
			throw error;
		}
	}

	end(chunk, encoding, callback) {
		if (typeof chunk === 'function') {
			return super.end(chunk);
		}

		if (chunk !== undefined && chunk !== null) {
			this.write(chunk, typeof encoding === 'string' ? encoding : undefined);
		}

		return super.end(typeof encoding === 'function' ? encoding : callback);
	}

	_write(chunk, encoding, callback) { // eslint-disable-line unicorn/prefer-private-class-fields
		const context = this.#contexts.shift();
		try {
			if (!refs.outputHandler) {
				throw new Error('AVA output streams can only be used in a test worker');
			}

			refs.outputHandler({
				type: 'test-output', context, label: this.#label, chunk,
			});
			callback();
		} catch (error) {
			callback(error);
		}
	}
}

export function createOutputStream(label) {
	if (typeof label !== 'string' || label.length === 0) {
		throw new TypeError('Expected a non-empty output stream label');
	}

	return new OutputStream(label);
}
