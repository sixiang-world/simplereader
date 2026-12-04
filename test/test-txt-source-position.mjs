import assert from 'node:assert/strict';
import { parseSourcePosition, resolveSourcePosition, sourceSignature } from '../shared/core/text/source-position.js';

const pos = (line, text) => ({ version: 1, kind: 'txt', line, signature: sourceSignature(text) });
const saved = pos(0, 'identical text');
const wrap = (...positions) => positions.map(sourcePosition => ({ sourcePosition }));
assert.deepEqual(parseSourcePosition(saved), saved);
assert.equal(parseSourcePosition({ ...saved, line: -1 }), null);
assert.equal(parseSourcePosition({ ...saved, kind: 'epub' }), null);
assert.equal(parseSourcePosition({ ...saved, signature: ' invalid' }), null);
assert.deepEqual(resolveSourcePosition(wrap(pos(1, 'different text'), saved, pos(2, 'identical text')), saved), { index: 1, exact: true });
assert.deepEqual(resolveSourcePosition(wrap(pos(1, 'identical text')), saved), { index: 0, exact: false });
assert.equal(resolveSourcePosition(wrap(pos(1, 'identical text'), pos(2, 'identical text')), saved), null);
assert.equal(resolveSourcePosition(wrap(pos(4, 'different text')), saved), null);
console.log('Source-position format, exact line zero, unique fallback and ambiguous matches passed');
