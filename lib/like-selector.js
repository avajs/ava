const isPrimitive = value => value === null || typeof value !== 'object';

export function isLikeSelector(selector) {
	// Require selector to be an array or plain object.
	if (
		isPrimitive(selector)
		|| (!Array.isArray(selector) && Reflect.getPrototypeOf(selector) !== Object.prototype)
	) {
		return false;
	}

	// Also require at least one enumerable property.
	const descriptors = Object.getOwnPropertyDescriptors(selector);
	return Reflect.ownKeys(descriptors).some(key => descriptors[key].enumerable === true);
}

export const CIRCULAR_SELECTOR = new Error('Encountered a circular selector');

// A regular expression in the selector matches a string value, like the
// `message` expectation in `t.throws()`. Reset `lastIndex` first, since
// `RegExp.prototype.test()` advances it for a regex with the `g` or `y` flag
// and reusing one would otherwise give a different result on the next call.
function matches(actual, selector) {
	if (typeof actual !== 'string' || !(selector instanceof RegExp)) {
		return false;
	}

	selector.lastIndex = 0;
	return selector.test(actual);
}

export function selectComparable(actual, selector, circular = [selector]) {
	if (isPrimitive(actual)) {
		return actual;
	}

	const comparable = Array.isArray(selector) ? [] : {};
	const enumerableKeys = Reflect.ownKeys(selector).filter(key => Reflect.getOwnPropertyDescriptor(selector, key).enumerable);
	for (const key of enumerableKeys) {
		const subselector = Reflect.get(selector, key);
		if (isLikeSelector(subselector)) {
			if (circular.includes(subselector)) {
				throw CIRCULAR_SELECTOR;
			}

			circular.push(subselector);
			comparable[key] = selectComparable(Reflect.get(actual, key), subselector, circular);
			circular.pop();
		} else {
			const actualValue = Reflect.get(actual, key);
			// If the selector is a regular expression that matches the string
			// value, use it as the comparable value so the comparison passes.
			// Otherwise keep the actual value, so failures diff the string
			// against the regular expression.
			comparable[key] = matches(actualValue, subselector) ? subselector : actualValue;
		}
	}

	return comparable;
}
