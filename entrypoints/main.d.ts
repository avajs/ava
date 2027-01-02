import type {Writable} from 'node:stream';

import type {TestFn} from '../types/test-fn.js';

export type * from '../types/assertions.js';
export type * from '../types/try-fn.js';
export type * from '../types/test-fn.js';
export type * from '../types/subscribable.js';

/**
Call to declare a test, or chain to declare setup or postcondition functions, or test modifiers
*/
declare const test: TestFn;

/**
Call to declare a test, or chain to declare setup or postcondition functions, or test modifiers
*/
export default test;

/**
Register a function to be called when AVA has completed a test run without uncaught exceptions or unhandled rejections.

Completion handlers are invoked in order of registration. Results are not awaited.
*/
declare const registerCompletionHandler: (handler: () => void) => void;
export {registerCompletionHandler};

/**
All output written to this stream is buffered, so use it judiciously.

Writes are attributed to the test or hook whose async context calls `write()`.
Output written outside a test or hook is unattributed.
*/
export declare function createOutputStream(label: string): Writable;
