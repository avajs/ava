import test from '@ava/test';

import improperUsageMessages from '../../lib/reporter/improper-usage-messages.js';

test('results when nothing is applicable', t => {
	const error = {
		improperUsage: {
			assertion: 'assertion',
			name: 'VersionMismatchError',
			snapPath: 'path',
			snapVersion: 2,
			expectedVersion: 1,
		},
	};

	const actualOutput = improperUsageMessages(error);

	t.is(actualOutput, null);
});
