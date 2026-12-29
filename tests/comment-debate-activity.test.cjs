const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'comment-debate-activity.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const exports_ = {};
vm.runInNewContext(outputText, { exports: exports_ });
const { withDebateActivity } = exports_;

test('collects segments from every debate on a comment', () => {
  const comment = withDebateActivity({
    id: 'a',
    debates: [{ segments: [{ created_at: '1' }] }, { segments: [{ created_at: '2' }] }],
  });

  assert.deepEqual(Array.from(comment.debate_segments, (segment) => segment.created_at), ['1', '2']);
  assert.equal(comment.has_debates, true);
  assert.equal('debates' in comment, false);
});

test('handles a single debate object and comments without debates', () => {
  assert.equal(withDebateActivity({ debates: { segments: [] } }).has_debates, true);
  for (const debates of [null, []]) {
    const comment = withDebateActivity({ debates });
    assert.equal(comment.has_debates, false);
    assert.equal(comment.debate_segments.length, 0);
  }
});
