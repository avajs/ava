import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {stripVTControlCharacters} from 'node:util';
import v8 from 'node:v8';

import arrify from 'arrify';
import {supportsColor, supportsColorStderr} from 'chalk'; // eslint-disable-line unicorn/import-style
import figures from 'figures';
import yargs from 'yargs';
import {hideBin} from 'yargs/helpers';

import {asyncEventIteratorFromApi} from './api-event-iterator.js';
import Api from './api.js';
import {chalk, set as setChalk} from './chalk.js';
import validateEnvironmentVariables from './environment-variables.js';
import normalizeExtensions from './extensions.js';
import {normalizeGlobs, normalizePattern} from './globs.js';
import isCi from './is-ci.js';
import {splitPatternAndLineNumbers} from './line-numbers.js';
import {loadConfig} from './load-config.js';
import normalizeNodeArguments from './node-arguments.js';
import Notices from './notices.js';
import pkg from './pkg.js';
import {configureEditorUrl} from './reporter/file-link.js';
import {formatNotice} from './reporter/notices.js';
import openWorkerOutputFiles from './worker-output-files.js';

const coerceLastValue = value => Array.isArray(value) ? value.pop() : value;

const BUNDLED_PLUGINS = [{namespace: 'tap', filename: new URL('plugin-support/tap-plugin.js', import.meta.url)}];
const TAP_ACTIVATION = {
	alias: 't', coerce: coerceLastValue, description: 'Generate TAP output', type: 'boolean',
};

const FLAGS = {
	concurrency: {
		alias: 'c',
		coerce: coerceLastValue,
		description: 'Max number of test files running at the same time (default: CPU cores)',
		type: 'number',
	},
	'fail-fast': {
		coerce: coerceLastValue,
		description: 'Stop after first test failure',
		type: 'boolean',
	},
	interactive: {
		alias: 'i',
		coerce: coerceLastValue,
		description: 'Navigate results during and after the run',
		type: 'boolean',
	},
	match: {
		alias: 'm',
		description: 'Only run tests with matching title (can be repeated)',
		type: 'string',
	},
	'no-worker-threads': {
		coerce: coerceLastValue,
		description: 'Don\'t use worker threads',
		type: 'boolean',
	},
	'node-arguments': {
		coerce: coerceLastValue,
		description: 'Additional Node.js arguments for launching worker processes (specify as a single string)',
		type: 'string',
	},
	serial: {
		alias: 's',
		coerce: coerceLastValue,
		description: 'Run tests serially',
		type: 'boolean',
	},
	timeout: {
		alias: 'T',
		coerce: coerceLastValue,
		description: 'Set global timeout (milliseconds or human-readable, e.g. 10s, 2m)',
		type: 'string',
	},
	'update-snapshots': {
		alias: 'u',
		coerce: coerceLastValue,
		description: 'Update snapshots',
		type: 'boolean',
	},
	verbose: {
		alias: 'v',
		coerce: coerceLastValue,
		description: 'Show individual test results grouped by file',
		type: 'boolean',
	},
	watch: {
		alias: 'w',
		coerce: coerceLastValue,
		description: 'Re-run tests when files change',
		type: 'boolean',
	},
	'write-worker-stdout': {
		coerce: coerceLastValue,
		description: 'Write complete worker stdout to a file',
		requiresArg: true,
		type: 'string',
	},
	'write-worker-stderr': {
		coerce: coerceLastValue,
		description: 'Write complete worker stderr to a file',
		requiresArg: true,
		type: 'string',
	},
};

const checkInspector = async () => {
	try {
		const {default: inspector} = await import('node:inspector');
		return inspector.url() !== undefined;
	} catch {
		return false;
	}
};

export default async function loadCli() { // eslint-disable-line complexity
	let stopForBrokenPipe = () => {};
	const handleOutputError = error => {
		if (error.code !== 'EPIPE') {
			throw error;
		}

		stopForBrokenPipe();
		process.exit(1); // eslint-disable-line unicorn/no-process-exit
	};

	process.stdout.on('error', handleOutputError);
	process.stderr.on('error', handleOutputError);

	// We'll enter debug mode if the main process is being inspected. This assumes the worker processes are automatically
	// inspected, too. It is not necessary to run AVA with the debug command, though it's allowed.
	const checkingInspector = checkInspector();

	// MARK: Notice management and exit handler
	const notices = new Notices();
	const pendingNotices = new Map();
	let writeNotice;
	let hasWrittenNoticesToStdout = false;
	notices.subscribe(event => {
		if (event.type !== 'published') {
			return;
		}

		if (writeNotice) {
			writeNotice(event.notice);
		} else {
			pendingNotices.set(JSON.stringify([event.notice.source, event.notice.id]), event.notice);
		}
	});
	const notice = (id, message = '', level = 'info', locations) => notices.publish({
		id, message, level, source: 'ava', locations,
	});

	const renderNotices = (shouldRedirectToStderr = false) => {
		const stream = shouldRedirectToStderr ? process.stderr : process.stdout;
		let hasWrittenHeading = false;
		writeNotice = item => {
			const text = formatNotice(item, undefined, stream);
			if (!hasWrittenHeading) {
				const heading = chalk.bold('Notices');
				stream.write(`${shouldRedirectToStderr && !supportsColorStderr ? stripVTControlCharacters(heading) : heading}\n`);
				hasWrittenHeading = true;
			}

			stream.write(`${shouldRedirectToStderr && !supportsColorStderr ? stripVTControlCharacters(text) : text}\n`);
			hasWrittenNoticesToStdout ||= !shouldRedirectToStderr;
		};

		for (const item of pendingNotices.values()) {
			writeNotice(item);
		}

		pendingNotices.clear();
	};

	const exit = message => {
		renderNotices(true);
		console.error(`\n${chalk.bold('Error')}\n${chalk.red(figures.warning)} ${message}`);
		process.exit(1); // eslint-disable-line unicorn/no-process-exit
	};

	// MARK: Parse preliminary CLI arguments before we're ready to load the full configuration
	const args = hideBin(process.argv);
	const preliminary = yargs(args).help(false).version(false)
		.parserConfiguration({'camel-case-expansion': false})
		.options({
			tap: TAP_ACTIVATION,
			color: {type: 'boolean'},
			config: {type: 'string'},
			watch: FLAGS.watch,
			help: {type: 'boolean'},
			version: {type: 'boolean'},
		})
		.parseSync();

	// MARK: Determine chalk options based on color support
	const chalkOptions = {level: preliminary.color === false ? 0 : (supportsColor ? supportsColor.level : 0)};
	setChalk(chalkOptions);
	configureEditorUrl(process.env.AVA_EDITOR_URL, message => {
		const highlighted = message.replaceAll(/\bAVA_EDITOR_URL\b|\b[a-z][\d+\-.a-z]*:/gu, token => chalk.cyan(token));
		notice('editor-url', highlighted, 'warning');
	});

	// MARK: Load configuration file
	let conf;
	try {
		const loaded = await loadConfig({configFile: preliminary.config});
		const configuredColor = preliminary.color ?? loaded.config.color;
		chalkOptions.level = configuredColor === false ? 0 : (supportsColor ? supportsColor.level : 0);
		setChalk(chalkOptions);

		if (loaded.unsupportedFiles.length > 0) {
			notice('unsupported-config-files', `AVA does not support JSON config, ignoring:\n\n${loaded.unsupportedFiles.join('\n')}`, 'warning', loaded.unsupportedFiles);
		}

		conf = loaded.config;
		if (conf.configFile && path.basename(conf.configFile) !== path.relative(conf.projectDir, conf.configFile)) {
			const configFile = stripVTControlCharacters(conf.configFile).replaceAll(/\p{Control}/gu, '');
			notice('config-file', `Using configuration from ${chalk.cyan(configFile)}`, 'info', [conf.configFile]);
		}
	} catch (error) {
		if (error && !preliminary.help && !preliminary.version) {
			exit(error.cause ? `${error.message}\n\n${chalk.gray(error.cause?.stack ?? error.cause)}` : error.message);
		}
	}

	// MARK: Select and negotiate plugins based on preliminary arguments and configuration
	const beforeSeparator = args.slice(0, args.includes('--') ? args.indexOf('--') : args.length);
	const selected = BUNDLED_PLUGINS.filter(({namespace}) =>
		Boolean(preliminary[namespace] ?? conf?.[namespace])
		|| beforeSeparator.some(argument => argument.startsWith(`--${namespace}-`) || argument.startsWith(`--no-${namespace}-`)));

	let plugins;
	let pluginFlags = {};
	if (selected.length > 0 && !preliminary.version && preliminary._[0] !== 'reset-cache') {
		const {default: ReporterHost} = await import('./plugin-support/reporter-host.js');
		plugins = new ReporterHost({
			plugins: selected.map(plugin => ({...plugin, options: conf?.[plugin.namespace]})),
			projectDir: conf?.projectDir,
			colorLevel: chalkOptions.level,
			reservedFlags: [...Object.keys(FLAGS), ...Object.values(FLAGS).flatMap(flag => flag.alias ?? []), 'worker-threads', 'color', 'config', 'help', 'version', 'break', 'host', 'port'],
			debug: preliminary._[0] === 'debug' || await checkingInspector,
			onNotice: item => notices.publish(item),
		});
		try {
			pluginFlags = await plugins.negotiate();
		} catch (error) {
			await plugins.close();
			exit(error.message);
		}
	}

	const commandFlags = {
		...FLAGS,
		'worker-threads': {type: 'boolean', hidden: true, coerce: coerceLastValue},
		tap: TAP_ACTIVATION,
		...Object.fromEntries(Object.entries(pluginFlags).map(([name, definition]) => [
			name, {...definition, coerce: coerceLastValue, ...((name === 'tap') && {alias: 't'})},
		])),
	};

	// MARK: Load final flags
	const hasActiveInspector = await checkingInspector;
	let debug = hasActiveInspector
		? {
			active: true,
			break: false,
			files: [],
			host: undefined,
			port: undefined,
		}
		: null;

	let isResetCache = false;

	const {argv} = yargs(hideBin(process.argv))
		.scriptName('ava')
		.version(pkg.version)
		.parserConfiguration({
			'boolean-negation': true,
			'camel-case-expansion': false,
			'combine-arrays': false,
			'dot-notation': false,
			'duplicate-arguments-array': true,
			'flatten-duplicate-arrays': true,
			'negation-prefix': 'no-',
			'parse-numbers': true,
			'populate--': true,
			'set-placeholder-key': false,
			'short-option-groups': true,
			'strip-aliased': true,
			'unknown-options-as-args': false,
		})
		.usage('$0 [<pattern>...]')
		.usage('$0 debug [<pattern>...]')
		.usage('$0 reset-cache')
		.options({
			color: {
				description: 'Force color output',
				type: 'boolean',
			},
			config: {
				description: 'Specific JavaScript file for AVA to read its config from, instead of using package.json or ava.config.* files',
			},
		})
		.command('* [<pattern>...]', 'Run tests', commandBuilder => commandBuilder.options(commandFlags).positional('pattern', {
			array: true,
			// eslint-disable-next-line @stylistic/max-len
			describe: 'Select which test files to run. Leave empty if you want AVA to run all test files as per your configuration. Accepts glob patterns, directories that (recursively) contain test files, and file paths optionally suffixed with a colon and comma-separated numbers and/or ranges identifying the 1-based line(s) of specific tests to run',
			type: 'string',
		}), argv => {
			if (debug) {
				debug.files = argv.pattern ?? [];
			}
		})
		.command(
			'debug [<pattern>...]',
			'Activate Node.js inspector and run a single test file',
			commandBuilder => commandBuilder.options(commandFlags).options({
				break: {
					description: 'Break before the test file is loaded',
					type: 'boolean',
				},
				host: {
					default: '127.0.0.1',
					description: 'Address or hostname through which you can connect to the inspector',
					type: 'string',
				},
				port: {
					default: 9229,
					description: 'Port on which you can connect to the inspector',
					type: 'number',
				},
			}).positional('pattern', {
				demand: true,
				// eslint-disable-next-line @stylistic/max-len
				describe: 'Glob pattern to select a single test file to debug, optionally suffixed with a colon and comma-separated numbers and/or ranges identifying the 1-based line(s) of specific tests to run',
				type: 'string',
			}),
			argv => {
				debug = {
					active: hasActiveInspector,
					break: argv.break === true,
					files: argv.pattern,
					host: argv.host,
					port: argv.port,
				};
			},
		)
		.command(
			'reset-cache',
			'Delete any temporary files and state kept by AVA, then exit',
			commandBuilder => commandBuilder,
			() => {
				isResetCache = true;
			},
		)
		.example('$0')
		.example('$0 test.js')
		.example('$0 test.js:4,7-9')
		.strictOptions()
		.fail(message => exit(message))
		.help();

	const combined = {...conf};
	for (const flag of Object.keys(FLAGS)) {
		if (flag === 'no-worker-threads' && Object.hasOwn(argv, 'worker-threads')) {
			combined.workerThreads = argv['worker-threads'];
			continue;
		}

		if (argv[flag] !== undefined) {
			if (flag === 'fail-fast') {
				combined.failFast = argv[flag];
			} else if (flag === 'update-snapshots') {
				combined.updateSnapshots = argv[flag];
			} else if (flag !== 'node-arguments') {
				combined[flag] = argv[flag];
			}
		}
	}

	const {nonSemVerExperiments: experiments, projectDir} = conf;

	// MARK: Execute reset cache command
	if (isResetCache) {
		const cacheDir = path.join(projectDir, 'node_modules', '.cache', 'ava');
		try {
			let entries;
			try {
				entries = fs.readdirSync(cacheDir);
			} catch (error) {
				if (error.code === 'ENOENT') {
					entries = [];
				} else {
					throw error;
				}
			}

			for (const entry of entries) {
				fs.rmSync(path.join(cacheDir, entry), {recursive: true, force: true});
			}

			if (entries.length === 0) {
				console.log(`\n${chalk.green(figures.tick)} No cache files to remove`);
			} else {
				console.log(`\n${chalk.green(figures.tick)} Removed AVA cache files in ${cacheDir}`);
			}

			process.exit(0); // eslint-disable-line unicorn/no-process-exit
		} catch (error) {
			exit(`Error removing AVA cache files in ${cacheDir}\n\n${chalk.gray(error?.stack ?? error)}`);
		}
	}

	// MARK: Configure plugins
	if (plugins) {
		try {
			await plugins.configure({flags: argv, mode: {watch: Boolean(argv.watch), debug: debug !== null}});

			if (!plugins.active) {
				await plugins.close();
				plugins = undefined;
			}
		} catch (error) {
			await plugins.close();
			exit(error.message);
		}
	}

	// MARK: Final configuration and flag validation
	if (argv.interactive && (!process.stdin.isTTY || !process.stdout.isTTY)) {
		exit('Interactive mode requires a terminal for standard input and output.');
	}

	if (plugins?.claimsStdout && argv.interactive) {
		exit('Interactive mode is unavailable when a reporter plugin claims stdout.');
	}

	if (argv.watch) {
		if (isCi) {
			exit('Watch mode is not available in CI, as it prevents AVA from terminating.');
		}

		if (debug !== null && !process.env.TEST_AVA) {
			exit('Watch mode is not available when debugging.');
		}

		if (!process.stdin.isTTY || !process.stdout.isTTY) {
			exit('Watch mode requires a terminal for standard input and output.');
		}

		if (plugins?.claimsStdout) {
			exit('Watch mode is unavailable when a reporter plugin claims stdout.');
		}
	}

	if (debug !== null) {
		if (isCi) {
			exit('Debugging is not available in CI.');
		}

		if (combined.timeout) {
			notice('debug-timeout-disabled', 'The timeout option has been disabled to help with debugging.', 'warning');
		}
	}

	if (Object.hasOwn(combined, 'concurrency') && (!Number.isSafeInteger(combined.concurrency) || combined.concurrency < 0)) {
		exit('The --concurrency or -c flag must be provided with a non-negative integer.');
	}

	if (Object.hasOwn(conf, 'sortTestFiles') && typeof conf.sortTestFiles !== 'function') {
		exit('’sortTestFiles’ must be a comparator function.');
	}

	if (Object.hasOwn(conf, 'watch')) {
		exit('’watch’ must not be configured, use the --watch CLI flag instead.');
	}

	if (Object.hasOwn(conf, 'ignoredByWatcher')) {
		exit('’ignoredByWatcher’ has moved to ’watchMode.ignoreChanges’.');
	}

	if (Object.keys(experiments).length > 0) {
		notice('experiments-enabled', 'Experiments are enabled. These are unsupported and may change or be removed at any time.', 'warning');
	}

	// MARK: Render notices
	if (plugins?.claimsStdout) {
		writeNotice = item => plugins.publish({type: 'notice', notice: item});
		for (const item of pendingNotices.values()) {
			writeNotice(item);
		}

		pendingNotices.clear();
	} else {
		renderNotices();
	}

	// MARK: Load providers
	const providers = [];
	if (Object.hasOwn(conf, 'typescript')) {
		const {default: providerManager} = await import('./provider-manager.js');
		try {
			const {identifier: protocol, level, main} = await providerManager.typescript(projectDir);
			providers.push({
				level,
				protocol,
				main: main({config: conf.typescript}),
				type: 'typescript',
			});
		} catch (error) {
			exit(error.message);
		}
	}

	// MARK: Normalize configuration
	let environmentVariables;
	try {
		environmentVariables = validateEnvironmentVariables(conf.environmentVariables);
	} catch (error) {
		exit(error.message);
	}

	let extensions;
	try {
		extensions = normalizeExtensions(conf.extensions, providers);
	} catch (error) {
		exit(error.message);
	}

	let globs;
	try {
		globs = normalizeGlobs({
			files: conf.files, ignoredByWatcher: conf.watchMode?.ignoreChanges, extensions, providers,
		});
	} catch (error) {
		exit(error.message);
	}

	const isWorkerThreadsEnabled = combined.workerThreads !== false;

	let nodeArguments;
	try {
		nodeArguments = normalizeNodeArguments(conf.nodeArguments, argv['node-arguments'], conf.explicitlyForwardNodeArguments !== false);
		// TODO: Remove `filterNodeArgumentsForWorkerThreads` in the next major release.
		if (isWorkerThreadsEnabled && 'filterNodeArgumentsForWorkerThreads' in conf) {
			const {filterNodeArgumentsForWorkerThreads: filter} = conf;
			nodeArguments = nodeArguments.filter(argument => filter(argument));
		}
	} catch (error) {
		exit(error.message);
	}

	const match = combined.match === '' ? [] : arrify(combined.match);

	// MARK: Determine parallel runs in CI environment
	let parallelRuns = null;
	if (isCi && combined.utilizeParallelBuilds !== false) {
		const {default: ciParallelVars} = await import('ci-parallel-vars');
		if (ciParallelVars) {
			const {index: currentIndex, total: totalRuns} = ciParallelVars;
			parallelRuns = {currentIndex, totalRuns};
		}
	}

	// MARK: Run AVA
	const input = debug ? debug.files : (argv.pattern ?? []);
	const cwd = process.cwd();
	const filter = input
		.map(pattern => splitPatternAndLineNumbers(pattern))
		.map(({pattern, ...rest}) => {
			const negated = pattern.startsWith('!');
			const resolved = path.resolve(cwd, negated ? pattern.slice(1) : pattern);
			const relative = normalizePattern(path.relative(projectDir, resolved));
			return {pattern: `${negated ? '!' : ''}${relative}`, ...rest};
		});

	let workerOutputFiles;
	if (argv['write-worker-stdout'] !== undefined || argv['write-worker-stderr'] !== undefined) {
		try {
			workerOutputFiles = await openWorkerOutputFiles({
				stdout: argv['write-worker-stdout'], stderr: argv['write-worker-stderr'], cwd,
			});
		} catch (error) {
			exit(`Could not open worker output file: ${error.message}`);
		}
	}

	const api = new Api({
		cacheEnabled: combined.cache !== false,
		captureWorkerOutput: workerOutputFiles && ((type, chunk) => workerOutputFiles.write(type, chunk)?.catch(error => {
			exit(`Could not write worker output file: ${error.message}`);
		})),
		chalkOptions,
		concurrency: combined.concurrency ?? 0,
		workerThreads: combined.workerThreads !== false,
		debug,
		environmentVariables,
		experiments,
		extensions,
		failFast: combined.failFast,
		failWithoutAssertions: combined.failWithoutAssertions !== false,
		globs,
		match,
		nodeArguments,
		parallelRuns,
		sortTestFiles: conf.sortTestFiles,
		projectDir,
		providers,
		ranFromCli: true,
		require: arrify(combined.require),
		serial: combined.serial,
		snapshotDir: combined.snapshotDir ? path.resolve(projectDir, combined.snapshotDir) : null,
		timeout: combined.timeout ?? '10s',
		updateSnapshots: combined.updateSnapshots,
		workerArgv: argv['--'],
	});

	let reporter;
	if (!plugins?.claimsStdout) {
		const {default: Reporter} = await import('./reporter/reporter.js');
		reporter = new Reporter({
			extensions: globs.extensions,
			projectDir,
			reportOutput: process.stdout,
			serial: combined.serial === true,
			workerOutput: process.stderr,
			debug,
			verbose: isCi || combined.verbose === true,
			watching: argv.watch,
			notices,
			initialOutputWasNotice: hasWrittenNoticesToStdout,
		});

		writeNotice = item => reporter.writeNotice(item);
	}

	stopForBrokenPipe = () => {
		api.abort();
	};

	let currentPlan;
	let runId = 0;
	let finishing;
	let isAborting = false;
	let reportedError;
	let hasFinishedPlugins = false;
	const messages = plugins ? await import('./plugin-support/run-messages.js') : undefined;
	const completeRun = async (reason, exitCode) => {
		reporter?.endRun();
		await workerOutputFiles?.flush();
		if (reporter && reason === 'interrupted') {
			await Promise.all([process.stdout, process.stderr].map(stream => new Promise((resolve, reject) => {
				stream.write('', error => {
					if (error) {
						reject(error);
					} else {
						resolve();
					}
				});
			})));
		}

		if (!plugins) {
			return;
		}

		const endStream = !navigation || isAborting || reason === 'interrupted';
		try {
			if (!currentPlan) {
				await plugins.close();
				hasFinishedPlugins = true;
				return;
			}

			await plugins.finish(messages.runEnd(currentPlan, runId, reason, exitCode), {interrupted: reason === 'interrupted', endStream});
			hasFinishedPlugins = endStream || plugins.flushTimedOut;
		} catch (error) {
			if (endStream && error !== reportedError) {
				console.error(error.message);
			}

			process.exitCode = 1;
			await plugins.close();
			hasFinishedPlugins = true;
			if (!endStream) {
				throw error;
			}
		}

		if (plugins.flushTimedOut) {
			process.exit(1); // eslint-disable-line unicorn/no-process-exit
		}
	};

	const finish = (reason, exitCode) => {
		finishing ??= completeRun(reason, exitCode);
		return finishing;
	};

	const finishPlugins = async () => {
		if (!plugins || hasFinishedPlugins) {
			return;
		}

		try {
			await plugins.finish(undefined, {interrupted: navigation.interrupted});
		} catch (error) {
			console.error(error.message);
			process.exitCode = 1;
		}

		if (plugins.flushTimedOut) {
			process.exitCode = 1;
		}
	};

	if (process.env.TEST_AVA) {
		const {controlFlow} = await import('./ipc-flow-control.js');
		const bufferedSend = controlFlow(process);

		api.on('run', ({data: plan}) => {
			if (isAborting) {
				return;
			}

			plan.status.on('stateChange', ({data: evt}) => {
				bufferedSend(evt);
			});
		});
	}

	if (combined.observeRun && experiments.observeRunsFromConfig) {
		combined.observeRun({
			events: asyncEventIteratorFromApi(api),
		});
	}

	api.on('run', ({data: plan}) => {
		if (isAborting) {
			return;
		}

		finishing = undefined;
		currentPlan = plan;
		runId++;
		notices.startRun(runId);
		reporter?.startRun(plan);
		if (plugins) {
			plugins.publish({type: 'run-start', runId, plan: messages.runPlan(plan, globs.extensions)});
		}

		plan.status.on('stateChange', ({data: evt}) => {
			navigation?.observe(evt);
			if (plugins && !finishing && !isAborting && !hasFinishedPlugins) {
				const event = messages.runEvent(evt, plan);
				if (event) {
					plugins.publish({type: 'event', runId, event});
				}
			}

			if (evt.type === 'end' || evt.type === 'interrupt') {
				// Write out code coverage data when the run ends, lest a process
				// interrupt causes it to be lost.
				v8.takeCoverage();
			}

			if (evt.type !== 'interrupt') {
				return;
			}

			plugins?.interruptFlush();
			finish('interrupted', 1).then(async () => {
				await workerOutputFiles?.close();
				process.exit(1); // eslint-disable-line unicorn/no-process-exit
			});
		});
	});

	let navigation;
	const finishRun = async (status, {watchRun = false} = {}) => {
		if (isAborting) {
			return;
		}

		const exitCode = navigation?.interrupted ? 1 : status.suggestExitCode({matching: (navigation?.match ?? match).length > 0});
		if (!watchRun || navigation?.interrupted) {
			process.exitCode = exitCode;
		}

		await finish(status.stats.internalErrors > 0 ? 'failed' : 'completed', exitCode);
	};

	const startWatch = async ({initialRun, isCurrent} = {}) => {
		const {available, start} = await import('./watcher.js');
		if (!available(projectDir)) {
			exit('Watch mode requires support for recursive fs.watch()');
			return;
		}

		let abortController;
		if (process.env.TEST_AVA) {
			const {takeCoverage} = await import('node:v8');
			abortController = new AbortController();
			process.on('message', message => {
				if (message !== 'abort-watcher') {
					return;
				}

				abortController.abort();
				takeCoverage();
			});
			process.channel?.unref();
		}

		if ((isCurrent && !isCurrent()) || !navigation.watching) {
			return;
		}

		reporter.watching = true;
		await start({
			api,
			globs,
			projectDir,
			providers,
			reporter,
			signal: abortController?.signal,
			navigation,
			initialRun: initialRun?.then(async status => {
				if (status) {
					await finishRun(status);
				}
			}),
			initialPlan: initialRun && currentPlan,
			ignoredPaths: workerOutputFiles?.paths,
			finishRun: status => finishRun(status, {watchRun: true}),
		});
	};

	const canInteract = !plugins?.claimsStdout && debug === null && process.stdin.isTTY && process.stdout.isTTY && typeof process.stdin.setRawMode === 'function' && !isCi;
	if (canInteract) {
		const {default: RunController} = await import('./reporter/run-controller.js');
		const invocationOptions = Object.entries({
			...commandFlags, color: {type: 'boolean'}, config: {type: 'string'},
		}).flatMap(([name, definition]) => {
			const value = argv[name];
			if (name === 'match' || name === 'tap' || value === undefined) {
				return [];
			}

			return definition.type === 'boolean'
				? [value ? `--${name}` : `--no-${name}`]
				: (Array.isArray(value) ? value : [value]).map(item => `--${name}=${item}`);
		});
		navigation = new RunController({
			api, reporter, filter, match, projectDir, cwd, invocationOptions, workerArgv: argv['--'] ?? [],
		});
		navigation.start();
		if (argv.interactive || argv.watch) {
			navigation.setWatching(Boolean(argv.watch));
			navigation.open();
		}
	}

	let isDebugWithoutSpecificFile = false;
	api.on('run', ({data: plan}) => {
		if (debug !== null && plan.files.length !== 1) {
			isDebugWithoutSpecificFile = true;
		}
	});

	navigation?.setRunning(true);

	let runStatus;
	let watching;
	let running;
	let watchRevision = 0;
	const abortForError = async error => {
		isAborting = true;
		reportedError = error;
		console.error(error.message);
		process.exitCode = 1;
		api.abort();
		navigation?.onQuitWatch?.();
		if (watching) {
			try {
				await watching;
			} catch (watchError) {
				if (watchError !== error) {
					console.error(watchError.message);
				}
			}
		}
	};

	if (navigation) {
		navigation.onWatch = () => {
			const revision = ++watchRevision;
			watching = startWatch({
				initialRun: navigation.running ? navigation.currentRun : Promise.resolve(),
				isCurrent: () => revision === watchRevision,
			});
		};
	}

	try {
		running = api.run({filter});
		if (navigation) {
			navigation.currentRun = running;
		}

		if (argv.watch) {
			navigation.onWatch();
		}

		runStatus = await (plugins ? Promise.race([running, plugins.failure]) : running);
	} catch (error) {
		navigation?.close();
		await abortForError(error);
		if (currentPlan) {
			await finish('failed', 1);
		} else {
			await plugins?.close();
		}

		await workerOutputFiles?.close();
		process.exitCode = 1;
		return;
	}

	if (isDebugWithoutSpecificFile && !debug.active) {
		navigation?.close();
		await workerOutputFiles?.close();
		exit('Provide the path to the test file you wish to debug');
		return;
	}

	try {
		await finishRun(runStatus);
	} catch (error) {
		await abortForError(error);
		if (plugins && !hasFinishedPlugins) {
			await plugins.close();
			hasFinishedPlugins = true;
		}

		navigation?.close();
		await workerOutputFiles?.close();
		return;
	}

	if (!navigation) {
		await workerOutputFiles?.close();
		return;
	}

	reporter.setRetainResults(true);
	navigation.setRunning(false);
	try {
		while (true) {
			if (watching) {
				if (!navigation.interrupted) {
					process.exitCode = 0;
				}

				const observed = watching;
				await (plugins ? Promise.race([observed, plugins.failure]) : observed); // eslint-disable-line no-await-in-loop
				if (watching === observed) {
					watching = undefined;
				}

				if (navigation.closed || !navigation.screen.isOpen) {
					break;
				}

				continue;
			}

			const action = await (plugins ? Promise.race([navigation.next(), plugins.failure]) : navigation.next()); // eslint-disable-line no-await-in-loop
			navigation.screen.setMessage('');
			if (watching) {
				continue;
			}

			if (!action || navigation.closed) {
				break;
			}

			finishing = undefined;
			navigation.screen.setRunStatus(undefined);
			navigation.setRunning(true);
			try {
				running = api.run(navigation.runOptions(action));
				navigation.currentRun = running;
				runStatus = await (plugins ? Promise.race([running, plugins.failure]) : running); // eslint-disable-line no-await-in-loop
			} catch (error) {
				navigation.screen.close();
				isAborting = true;
				reportedError = error;
				console.error(error.message);
				api.abort();
				process.exitCode = 1;
				await finish('failed', 1); // eslint-disable-line no-await-in-loop
				return;
			}

			await finishRun(runStatus); // eslint-disable-line no-await-in-loop
			navigation.setRunning(false);
		}
	} catch (error) {
		await abortForError(error);
		if (plugins && !hasFinishedPlugins) {
			await plugins.close();
			hasFinishedPlugins = true;
		}
	} finally {
		try {
			navigation.close();
		} finally {
			try {
				await finishPlugins();
			} finally {
				await workerOutputFiles?.close();
			}
		}
	}
}
