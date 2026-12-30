import {Session} from 'node:inspector';

// Set a one-shot breakpoint on the selected test callback from inside the worker. The runner installs it immediately
// before running the test, after setup hooks.
export default class TestBreakpoint {
	#session;

	constructor() {
		this.#session = new Session();
		this.#session.connect();
	}

	#post(method, parameters) {
		return new Promise((resolve, reject) => {
			this.#session.post(method, parameters, (error, result) => {
				if (error) {
					reject(error);
				} else {
					resolve(result);
				}
			});
		});
	}

	async install(implementation) {
		// Avoid overwriting a property belonging to the test or its environment.
		let key = '__avaDebugTest';
		while (Object.hasOwn(globalThis, key)) {
			key += '_';
		}

		await this.#post('Debugger.enable');
		// Inspector needs an evaluated object reference to target this callback. Remove the temporary global once inspector
		// holds the reference.
		Object.defineProperty(globalThis, key, {value: implementation, configurable: true});
		let result;
		try {
			({result} = await this.#post('Runtime.evaluate', {
				expression: `globalThis[${JSON.stringify(key)}]`, objectGroup: 'ava-debug-test',
			}));
		} finally {
			delete globalThis[key];
		}

		let {objectId} = result;
		let location;
		for (;;) {
			const {internalProperties} = await this.#post('Runtime.getProperties', {objectId, ownProperties: true}); // eslint-disable-line no-await-in-loop
			// A proxy can intercept calls, so its underlying target is not a reliable location for the callback.
			if (internalProperties?.some(property => property.name === '[[Handler]]')) {
				throw new Error('Proxy callbacks cannot be targeted reliably');
			}

			// Unwrap bound functions to find the implementation's source location.
			const target = internalProperties?.find(property => property.name === '[[TargetFunction]]')?.value?.objectId;
			if (!target) {
				location = internalProperties?.find(property => property.name === '[[FunctionLocation]]')?.value?.value;
				break;
			}

			objectId = target;
		}

		// Prefer a source breakpoint at the first executable location. If inspector cannot provide one, break when the
		// function object is called instead.
		const possible = location && await this.#post('Debugger.getPossibleBreakpoints', {start: location, restrictToFunction: true});
		const first = possible?.locations?.[0];
		const {breakpointId} = first
			? await this.#post('Debugger.setBreakpoint', {location: first})
			: await this.#post('Debugger.setBreakpointOnFunctionCall', {objectId});
		this.#session.on('Debugger.paused', ({params}) => {
			// Remove only our breakpoint after it is hit, leaving the debugger paused.
			if (params.hitBreakpoints?.includes(breakpointId)) {
				this.#session.post('Debugger.removeBreakpoint', {breakpointId}, error => {
					if (error) {
						console.error(`AVA could not remove the selected test breakpoint: ${error.message}`);
					}
				});
			}
		});
		await this.#post('Runtime.releaseObjectGroup', {objectGroup: 'ava-debug-test'});
	}

	close() {
		this.#session.disconnect();
	}
}
