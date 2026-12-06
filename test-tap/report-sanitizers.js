import {test} from 'tap';

import report from './helper/report.js';

test('report comparison ignores only the Node parser internal location', t => {
	const {nodeParserLocation} = report.sanitizers;
	const frame = line => `compileSourceTextModule (node:internal/modules/esm/utils:${line}:16)`;
	t.equal(nodeParserLocation(frame(355)), nodeParserLocation(frame(356)));
	t.equal(nodeParserLocation('at /tests/example.js:355:16'), 'at /tests/example.js:355:16');
	t.equal(nodeParserLocation('Unexpected token do'), 'Unexpected token do');
	t.equal(nodeParserLocation('otherFunction (node:internal/modules/esm/utils:355:16)'), 'otherFunction (node:internal/modules/esm/utils:355:16)');
	t.end();
});
