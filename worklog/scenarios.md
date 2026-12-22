# Test scenarios worklog

Working notes for a proposed `scenario()` API. This is a design discussion, not an implemented feature or a settled specification. It relates to [issue #222](https://github.com/avajs/ava/issues/222), particularly the desire to refine setup for subsets of tests without introducing nested tests or `describe` blocks.

## Direction

A scenario describes reusable test behavior, not a nested test suite. Tests remain independently declared and reported. Composition is separate from the `test` object.

Scenarios follow ordinary AVA behavior unless the scenario-specific decisions below say otherwise. Test and lifecycle declarations remain synchronous and cannot be nested inside tests.

The preferred shape is an exported `scenario(options)` that creates a fresh root, and an instance method `.extend(options)` that derives a new layer. Both accept omitted options, creating an empty root or child layer. The returned instance exposes `test` and `serial` and can use private fields to hold its configuration. Neither `test` nor `serial` can be passed as a parent. Each layer has at most one parent; reusable setup functions can be composed when needed. Existing file-wide lifecycle functions do not implicitly affect a fresh scenario. Each extension creates a new layer; siblings do not add configuration to one another.

Option values are captured when a scenario is created; later changes to the options object do not change its title, guard or builder functions. Unrecognized option names and invalid values are rejected immediately; `undefined` optional values are treated as omitted.

A scenario can be exported from a helper and reused in multiple test files; setup and lifecycle state are separate per file (because files run in separate threads / processes).

Each fresh root starts with an empty object as its context.

Ordinary file-wide lifecycle functions apply to ordinary tests, not scenario tests. If a file has only scenario tests, its ordinary `test.before` and `test.after` do not run.

Use ordinary JavaScript functions accepting a scenario's test chain to register common tests against multiple configurations; the initial API does not include multi-scenario registration.

Illustrative only; exact option signatures are not settled:

```js
import {scenario} from 'ava';

const database = scenario({
	title: 'database',
	setup: async t => {
		const db = await openDatabase();
		t.teardown(() => db.close());
		return {db};
	},
});

const users = database.extend({
	title: 'users',
	setupEach: async t => ({
		user: await t.context.db.createUser(),
	}),
});

const {test: userTest, serial} = users;
userTest('can log in', t => {
	// t.context includes db and user.
});
```

## Proposed signatures

The public shape can be expressed in TypeScript as follows. `Spread<Base, Addition>` here is a **placeholder for a yet-to-be-defined type**, not a complete implementation: it must model the agreed object-spread precedence, including optional and conditional additions.

```ts
type BuilderContext<C> =
	Omit<ExecutionContext<C>, 'context'> & {readonly context: Readonly<C>};
type Additions = object | void;
type Builder<C, A extends Additions> =
	(t: BuilderContext<C>) => A | PromiseLike<A>;

type ScenarioOptions<PerTest, Once, S extends Additions, E extends Additions> = {
	title?: string | undefined;
	setup?: Builder<Once, S> | undefined;
	setupEach?: Builder<Spread<PerTest, S>, E> | undefined;
} & (
	| {runIf?: boolean | undefined; skipIf?: undefined}
	| {runIf?: undefined; skipIf?: boolean | undefined}
);

export interface Scenario<PerTest, Once = PerTest> {
	test: TestFn<PerTest, Once>;
	serial: SerialFn<PerTest, Once>;
	extend<S extends Additions = void, E extends Additions = void>(
		options?: ScenarioOptions<PerTest, Once, S, E>,
	): Scenario<Spread<Spread<PerTest, S>, E>, Spread<Once, S>>;
}

export declare function scenario<S extends Additions = void, E extends Additions = void>(
	options?: ScenarioOptions<{}, {}, S, E>,
): Scenario<Spread<Spread<{}, S>, E>, Spread<{}, S>>;
```

`TestFn<PerTest, Once = PerTest>` and `SerialFn<PerTest, Once = PerTest>` would use `Once` for `before` and `after` and `PerTest` for tests, `beforeEach` and `afterEach`. Conditional chains preserve both types. The runtime still validates additions as plain objects; TypeScript's structural `object` type cannot establish that an object has a plain prototype.

A small TypeScript 6.0.3 experiment with this generic structure inferred the common cases, including async builders, extensions, contextual `setupEach`, conditional `undefined`, and readonly builder context. It used a simplified `Spread`, so it does not establish correctness for optional properties. It also exposed an inference problem: if a context-sensitive `setupEach` property appears before a context-sensitive `setup` property, the prototype fails to infer the setup additions. Putting `setup` first or referring to a separately declared setup function worked in the experiment. Whether the final declaration can avoid dependence on property order is left to implementation.

For the spread type, the following cases distinguish absence from an explicit `undefined`:

- If the base has a required `value: number` and the addition has `value?: string`, the result still has a required `value`. Its value may be the inherited number or the new string.
- With TypeScript's `exactOptionalPropertyTypes` disabled, the optional addition may also explicitly contain `value: undefined`; the result type must allow `undefined`. With it enabled, `undefined` is possible only if explicitly included in the addition's property type.
- A returned `{value: undefined}` always overrides the inherited value; a builder returning `undefined` supplies no additions.
- Copied top-level properties are writable, including properties that were readonly on an input; enumerable symbol properties are included.

A separate TypeScript 6.0.3 experiment modeled these cases with both optional-property modes. Its spread helper is not complete: for example, it loses a specific override when the inherited context has a string index signature. Index signatures require a sound approximation rather than treating that prototype as the final `Spread` type.

## Hook registration and inheritance

Lifecycle functions registered through a layer's `test` or `serial` apply **only to that layer**, not to descendants. They apply to that layer's tests regardless of declaration order, as ordinary AVA hooks do. In contrast, the parent's option-provided `setup` and `setupEach` are inherited context builders. `setup` is called once and its context contribution is stored for the layer and its descendants; `setupEach` is called as needed for each test in the subtree.

Scenarios expose both `test` and `serial`: `test` is concurrent by default, while `serial` is always serial and is the same function as `test.serial`. Their chains support the same applicable modifiers and methods as ordinary AVA test chains, including `.skip`, `.only`, `.failing`, `.todo`, macros and lifecycle registration. Choosing a serial default is a possible future enhancement, not an option in the initial design. Without `--serial`, each scenario's explicitly serial tests run as a contiguous block in declaration order within that block.

## Lifecycle and context

The options are named `setup` and `setupEach`. They accept functions, not macro objects; local lifecycle hooks continue to support macros. `setup` runs once per layer, parent to child, and receives its parent's once-only context. A layer's `setup` completes before its registered `before` hooks. `setupEach` runs for each test, parent to child, and sees its own layer's context and its parent's per-test additions, not descendant contexts. A layer's `setupEach` completes before its registered `beforeEach` hooks.

Builders may use assertions but are not required to, as with AVA's existing setup hooks.

As with ordinary tests, a `t.try()` attempt does not rerun per-test setup or hooks; existing attempt context-copy semantics apply.

Once-only setup on a parent is shared by the combined tests on that layer and its descendants. A registered `after` is layer-local, not a postcondition for descendant tests. Only selected, runnable tests count when deciding whether to run setup; skipped tests and todos do not. Skipped scenarios avoid setup. If only descendant tests are selected, the parent's inherited `setup` runs, but its local `before` and `after` do not.

The return from `setup` or `setupEach` supplies **properties to merge**, not a replacement context. Assigning `t.context` itself in either builder throws. Its context is shallowly read-only: assigning, deleting or defining top-level properties throws, while nested objects remain mutable. TypeScript marks the builder's `t.context` property read-only and represents the context as shallow `Readonly`. `undefined` means no additions. Additions must be plain, non-null objects (including null-prototype objects); other return values are rejected. Builders may return promise-like values resolving to these additions or `undefined`, matching AVA's existing thenable support, but do not support observables. Regular hooks may assign arbitrary values to `t.context` today; a non-plain context is an error when a scenario needs to merge it.

Merging is shallow and follows object-spread semantics: enumerable own string and symbol properties are copied; nested objects remain shared references. At each layer, merge its `setup` additions before its `setupEach` additions. Deeper layers win collisions; within a layer `setupEach` wins over `setup`. Infer builder additions from the awaited return value, treating no return as no additions. Conditional returns and optional properties must be reflected in the context type, including possibly absent properties when a builder can return `undefined` and inherited values when an override may not occur. Infer the contexts of `test` and `serial` using the same precedence.

Registered `before` and `after` hooks receive the once-only context type; `beforeEach` and `afterEach` receive the per-test context type. A local `before` hook's top-level context changes are visible to its local `after`, but are not passed to its scenario's `setupEach` or tests, nor to descendants; the parent's `setupEach` for a descendant receives the inherited builder context. A local `beforeEach` shares its mutable context with that layer's test and `afterEach`. Layer-local postconditions do not run for descendant tests. Assignments to a child's context do not update the parent's properties, although shared nested object mutations remain visible.

Use the same context type for ordinary and `.always` postconditions, as AVA does today. The type does not model every failure state; an `.always` postcondition must account for the possibility that a local `before` or `beforeEach` failed.

Add a second `TestFn` type parameter for the once-only context used by `before` and `after`, defaulting to the first parameter for existing usage. Propagate it through `serial` and conditional chains, and verify compatibility with existing consumers using type tests. A helper expecting `TestFn<FullContext>` may need to account for the second parameter to accept a scenario whose once-only context differs.

## Unwinding and failure

A layer is entered immediately before its own `setup` or `setupEach` begins, after required parent builders succeed. If it has no builder for that phase, it is entered before its local lifecycle or test begins.

Lifecycle functions registered on `test` or `serial` run only for their own layer; a descendant test does not run its parent's postconditions. The parent's inherited `setup` and `setupEach` are context builders, not inherited lifecycle functions.

If a layer's `setup` fails, skip its tests and descendant tests; independent sibling scenarios may continue. Report the setup failure without also marking each blocked test as failed. The layer's `after` hooks, including `after.always`, do not run; a child not entered because its parent's `setup` failed does not run its `after` hooks either. A local `before` failure blocks only that layer's tests, not descendant tests; its local `after.always` still runs.

A `setupEach` failure affects only its test; other tests may continue. Report the setup failure without also marking the blocked test as failed. The corresponding `afterEach` hooks, including `afterEach.always`, do not run, whether the failed builder belongs to the test's own layer or an ancestor.

If one local test passes but another is blocked by a `setupEach` failure, ordinary `after` is suppressed; `after.always` may run.

If `setupEach` fails for all selected tests in a layer before their test bodies run, the layer's ordinary `after` does not run; its `after.always` runs if its local `before` ran. Otherwise neither runs. This follows ordinary AVA's distinction between `after` and `after.always` after a `beforeEach` failure, while limiting the postcondition to a layer where the local `before` ran. Scenario `setupEach` failure also deliberately differs for per-test postconditions: its corresponding `afterEach.always` does not run.

Tests blocked by builder failures retain AVA's existing “remaining” reporting rather than receiving a separate blocked status.

Builder failures have automatic `setup` or `setupEach` titles with the scenario prefix; `setupEach` failure titles also identify the affected test.

A failure in a descendant or independent sibling does not by itself suppress the layer's ordinary `after`; it runs only if all of that layer's own selected tests and hooks pass. With fail-fast enabled, a setup failure can prevent other eligible tests from starting across scenarios.

If fail-fast prevents selected tests in a layer from starting after its local `before` succeeds, skip its ordinary `after`. Its `after.always` is eligible only if a test in that layer started, except for the `setupEach` failure case above; if none started, no `after` hooks run. A test starts for this purpose when its layer's per-test lifecycle begins after applicable `setupEach` builders succeed; the test body need not run, so a local `beforeEach` failure still makes the layer's `after.always` eligible. A local `before` failure is another exception: its `after.always` still runs even though no local test started.

Ordinary `afterEach` runs only if its test passes; `afterEach.always` also runs after a local `beforeEach` or test failure, provided the `setupEach` builders succeeded. A local `afterEach` or per-test teardown failure prevents the layer's ordinary `after`, without changing the test's own result for a postcondition failure.

Postconditions may assert; a parent's local `after` does not wait for descendant tests. A teardown registered in local `before` waits only for that layer's own tests and local `after`, not descendant tests. A layer's `setup` teardown waits for its local `after` and `before` teardowns when present, all selected descendant tests, and descendant setup teardowns to finish, keeping resources available throughout. Selected tests that cannot start because setup fails or fail-fast stops them count as settled for cleanup. This cleanup also runs for layers with descendant tests but no local tests. Documentation must make clear that cleanup of shared setup resources belongs in a `t.teardown()` registered in `setup`, not in `after`.

For each test, test-registered teardowns run before its local `afterEach` postconditions, as in AVA today. These are followed by teardowns registered in local `beforeEach`, then `setupEach` teardowns in reverse setup order, from child to parent. A builder teardown sees the shallowly read-only context available to that builder when it was registered, not additions returned later or descendant contexts. Already registered `setup` and `setupEach` teardowns still run if their setup fails. Cleanup retains AVA's existing limitations: timeouts, uncaught exceptions, interruptions or forced termination may prevent it from running.

## Selection, titles and scheduling

The `skipIf` and `runIf` options are booleans evaluated when the scenario is created, as with test declarations. A scenario must not define both. A guarded-out scenario skips its runnable tests and descendants even if their own guards would permit them to run. Todos remain visible as todos, and a guarded-out `test.only` does not exclude other tests, matching AVA's conditional test modifiers. Skipped scenarios do not run setup.

An active `.only` is file-wide across ordinary and scenario tests, regardless of which chain declares it.

Titles remain unique within the file. The optional `title` option supplies a non-empty string as the scenario prefix; omit it for no prefix. Prefixes accumulate from parent to child using AVA's default title separator, and are applied after a macro produces its title. A test's `t.title` includes the full prefix. Setup functions and postconditions also see their applicable prefixes in `t.title`, matching their reported failure titles. Filtering remains title-based; snapshot storage remains file-based and indexed by unique test titles. `t.snapshot()` is only available in tests, not hooks.

Initially, reporters and tooling receive full prefixed titles, not separate scenario identity or prefix metadata.

Static discovery is best effort; document that dynamically generated registrations or prefixes may not be discoverable without executing code.

Different scenario layers may share a prefix or have no prefix; consequently, setup failures may have identical reported titles. Test titles must still be unique.

Line-number selection targets test declarations as today; selecting a scenario's creation line does not select its tests.

When no serial test is active, independent sibling scenario setup and postconditions may overlap. Once a parent's `setup` completes, its local `before` may overlap a child's `setup`. A serial test must not overlap another scenario's setup, postconditions or teardowns. This isolation also applies between scenario serial tests and ordinary file-wide lifecycle functions, in both directions. An unrelated scenario with only concurrent tests waits until all serial tests finish before its once-only `setup` starts. These constraints need to be reconciled with shared setup and AVA's existing serial-before-concurrent scheduling.

Without `--serial`, for serial tests declared in the order A, B, A, the two A tests run together rather than interleaving with B. Ordinary file-wide `test.serial` tests form one block as well. By default, blocks run in the declaration order of their first runnable test. With `--serial`, if at least one runnable scenario test is selected, the file instead runs all its tests, including ordinary tests, in file declaration order, so A, B, A stays A, B, A; they are not grouped into scenario blocks. Skipped or filtered-out scenario tests alone do not trigger this ordering.

For seeded randomization, serial tests retain their declared order, but normally concurrent tests can shuffle within and across blocks, referring to the [randomization proposal](https://github.com/avajs/ava/issues/595#issuecomment-7463024726). Without `--serial`, randomization does not reorder explicitly serial scenario blocks or the tests within them. With `--serial`, neither file order nor test order is randomized. Files without selected runnable scenario tests retain AVA's existing `--serial` behavior, running explicitly serial tests before normally concurrent tests.

Seeded start order applies to the start of each test's per-test lifecycle, including `setupEach`, not necessarily to the test body. This scheduling boundary differs from the `after.always` eligibility boundary above, which follows successful `setupEach` builders. Even if a later scenario's once-only setup finishes first, its test waits for the earlier per-test lifecycle to start. Per-test setup and test bodies may overlap afterward, and bodies may start in a different order. If an earlier test is blocked, it must settle rather than blocking later tests indefinitely.

Setup needed only by a later serial block starts when that block is reached, rather than being run speculatively before earlier blocks. An ancestor setup already needed by an earlier block may of course run earlier. Local `before` hooks, including ordinary `test.before`, likewise wait until their serial block is reached. Under `--serial`, a scenario's once-only `setup` waits until its first selected local or descendant test is reached, while its local `before` waits until its first local test is reached. In a mixed file, ordinary `test.before` likewise waits until the first ordinary test is reached.

Each serial test's full per-test lifecycle, including inherited `setupEach`, local hooks, the test and teardowns, stays inside its block when blocks apply and does not overlap another serial test.

When all of a scenario's selected runnable tests are in its serial block and it has no selected descendants, its eligible `after` hooks and once-only teardowns finish before the next serial block starts. The same applies to the ordinary file-wide block when it contains all selected runnable ordinary tests. Thus an `after` failure can prevent the next block from starting under fail-fast. Shared setup teardown still waits for selected descendants where applicable; when the last selected descendant finishes in a serial block, the newly eligible ancestor teardown finishes before the next block starts. Under `--serial`, for the order A1, B1, A2, A's shared setup stays alive through A2; if B1 is B's last selected test, B's eligible `after` and teardowns finish before A2 starts.

## Remaining questions

- Finalize and verify the proposed TypeScript signatures, including precise `Spread` behavior and `TestFn` compatibility.
- Decide how context-typed macros from `scenario.test.macro()` can be registered on lifecycle methods whose once-only context differs; leave this to implementation.
- A future enhancement could provide an optional title function receiving the default separator and unjoined parent prefixes.
- Define the runtime and typing model in enough detail to implement the agreed layer-specific context views and precedence, including regular hooks that mutate or replace `t.context`, and async setup.
- Work out scheduling against the agreed lifecycle and randomization rules.
- Defer to the randomization design how the CLI handles `--serial` combined with `--randomize` or `--seed`, given that serial runs are not randomized.
- Define how reusable scenarios bind to a test file and maintain per-file setup and lifecycle identity.
- Deletion or replacement markers for context are a possible future idea, not part of this design.
