import {format} from 'node:util';

import concordanceOptions from './concordance-options.js';
import concordance from './concordance.js';

function formatString(value) {
	if (
		typeof value === 'object'
		&& value !== null
		&& Object.getPrototypeOf(value) === null
		&& typeof value.toString !== 'function'
		&& typeof value.valueOf !== 'function'
		&& value[Symbol.toPrimitive] === undefined
	) {
		return Object.prototype.toString.call(value);
	}

	return String(value);
}

function formatFallback(value) {
	return typeof value === 'string'
		? value
		: concordance().format(value, concordanceOptions);
}

const tokenFormatters = {
	s: formatString,
	d: value => format('%d', value),
	i: value => format('%i', value),
	f: value => format('%f', value),
	j: value => format('%j', value),
	o: value => concordance().format(value, concordanceOptions),
	O: value => concordance().format(value, concordanceOptions),
};

export default function formatLog(...inputArgs) {
	if (inputArgs.length === 0) {
		return '';
	}

	const [first, ...rest] = inputArgs;
	if (typeof first !== 'string') {
		return inputArgs.map(value => formatFallback(value)).join(' ');
	}

	if (rest.length === 0) {
		return first;
	}

	let argIndex = 0;
	let formatted = first.replaceAll(/%(?<token>[%Odfijos])/g, (match, token) => {
		if (token === '%') {
			return '%';
		}

		return argIndex < rest.length
			? tokenFormatters[token](rest[argIndex++])
			: match;
	});

	for (const value of rest.slice(argIndex)) {
		formatted += ` ${formatFallback(value)}`;
	}

	return formatted;
}
