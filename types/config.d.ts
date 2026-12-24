/**
Configuration for AVA, as set in the `ava` section of `package.json` or in an `ava.config.js` or
`ava.config.mjs` file.

See the [configuration documentation](https://github.com/avajs/ava/blob/main/docs/06-configuration.md) for details.
*/
export type Config = {
	/**
	Glob patterns of test files. Files with an underscore prefix are ignored.
	*/
	files?: readonly string[];

	/**
	Options for [watch mode](https://github.com/avajs/ava/blob/main/docs/recipes/watch-mode.md).
	*/
	watchMode?: {
		/**
		Glob patterns of files to ignore in watch mode.
		*/
		ignoreChanges?: readonly string[];
	};

	/**
	Only run tests with titles matching these patterns.
	*/
	match?: readonly string[];

	/**
	Cache compiled files under `node_modules/.cache/ava`. If `false`, files are cached in a
	temporary directory instead.
	*/
	cache?: boolean;

	/**
	Max number of test files running at the same time. By default the number of CPU cores is used.
	*/
	concurrency?: number;

	/**
	Run tests in worker threads. If `false`, tests are run in child processes.
	*/
	workerThreads?: boolean;

	/**
	Stop running further tests once a test fails.
	*/
	failFast?: boolean;

	/**
	If `false`, do not fail a test that didn't run assertions.
	*/
	failWithoutAssertions?: boolean;

	/**
	Environment variables to make available to the tests. They override the ones in `process.env`.
	*/
	environmentVariables?: Record<string, string>;

	/**
	Prevent parallel execution of tests within a file.
	*/
	serial?: boolean;

	/**
	Generate TAP output.
	*/
	tap?: boolean;

	/**
	Enable verbose output.
	*/
	verbose?: boolean;

	/**
	A fixed location for storing snapshot files.
	*/
	snapshotDir?: string;

	/**
	Extensions of test files. This overrides the default of `['mjs', 'js']`, so include those if you
	still want them.
	*/
	extensions?: readonly string[];

	/**
	[Extra modules to load before test files](https://github.com/avajs/ava/blob/main/docs/06-configuration.md#requiring-extra-modules).
	Provide a module, optionally together with arguments to call it with.
	*/
	require?: string | ReadonlyArray<string | readonly [path: string, ...args: unknown[]]>;

	/**
	Time until a test is considered stalled, as milliseconds or a human-readable string such as
	`'10s'`. The default is 10 seconds.
	*/
	timeout?: string | number;

	/**
	Arguments used to launch worker processes and threads.
	*/
	nodeArguments?: readonly string[];

	/**
	If `false`, arguments passed to `node` when starting AVA are not forwarded to the workers.
	This option will be removed in the next major release.
	*/
	explicitlyForwardNodeArguments?: boolean;

	/**
	Filter the Node.js arguments sent to worker threads. Ignored for worker processes.

	@deprecated Set `explicitlyForwardNodeArguments` to `false` and compute `nodeArguments` instead.
	This option will be removed in the next major release.
	*/
	filterNodeArgumentsForWorkerThreads?: (argument: string) => boolean;

	/**
	A comparator to sort test files with. Only available when using an `ava.config.*` file.
	*/
	sortTestFiles?: (a: string, b: string) => number;

	/**
	If `false`, disable parallel builds in CI.
	*/
	utilizeParallelBuilds?: boolean;

	/**
	Configuration for [`@ava/typescript`](https://github.com/avajs/typescript), which has to be
	installed separately. Provide it to run tests written in TypeScript.
	*/
	typescript?: Record<string, unknown>;

	/**
	Opt in to [experimental features](https://github.com/avajs/ava/blob/main/docs/06-configuration.md#experiments).
	These may change or be removed at any time.
	*/
	nonSemVerExperiments?: {
		observeRunsFromConfig?: boolean;
	};

	/**
	Force or disable color output.
	*/
	color?: boolean;
};

/**
A function that returns the configuration to apply, optionally as a promise. It's called with an
object containing a `projectDir` property, which you could use to change the returned
configuration.
*/
export type ConfigFactory = (options: {projectDir: string}) => Config | Promise<Config>;
