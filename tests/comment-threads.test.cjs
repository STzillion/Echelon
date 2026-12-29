const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'comment-threads.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const exports_ = {};
vm.runInNewContext(outputText, { exports: exports_ });
const { groupCommentsByThread, findOffscreenThreads } = exports_;

test('groups nested replies under the top of their thread in the given order', () => {
  const threads = groupCommentsByThread([
    { id: 'nested', parent_comment_id: 'reply' },
    { id: 'a' },
    { id: 'b' },
    { id: 'reply', parent_comment_id: 'a' },
    { id: 'orphan', parent_comment_id: 'unloaded' },
  ]);
  const ids = (rootId) => Array.from(threads.get(rootId), (comment) => comment.id);

  assert.deepEqual(ids('a'), ['nested', 'a', 'reply']);
  assert.deepEqual(ids('b'), ['b']);
  assert.deepEqual(ids('unloaded'), ['orphan']);
});

test('only threads more than a screen away are treated as off-screen', () => {
  const layouts = {
    farAbove: { y: 0, height: 100 },
    justAbove: { y: 500, height: 100 },
    visible: { y: 1100, height: 100 },
    justBelow: { y: 2000, height: 100 },
    farBelow: { y: 2600, height: 100 },
  };

  const offscreen = findOffscreenThreads(layouts, 100, 1100, 500);

  assert.deepEqual(Object.keys(offscreen), ['farAbove', 'farBelow']);
  assert.equal(offscreen.farAbove, 100);
});
