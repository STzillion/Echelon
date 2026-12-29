const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function load(tables, errors = {}) {
  const supabase = {
    from: (table) => ({
      select() { return this; },
      in: async (field, values) => ({
        data: errors[table] ? null : tables[table].filter((row) => values.includes(row[field])),
        error: errors[table] ?? null,
      }),
    }),
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'comment-debate-activity.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: () => ({ supabase }), console: { error() {} } });
  return exports.attachDebateSegments;
}

const tables = {
  Debate: [{ id: 'd1', root_comment_id: 'a' }, { id: 'd2', root_comment_id: 'a' }],
  DebateSegment: [{ debate_id: 'd1', created_at: '1' }, { debate_id: 'd2', created_at: '2' }],
};

test('attaches segments from every debate on a comment', async () => {
  const [a, b] = await load(tables)([{ id: 'a' }, { id: 'b' }]);

  assert.deepEqual(Array.from(a.debate_segments, (segment) => segment.created_at), ['1', '2']);
  assert.equal(a.has_debates, true);
  assert.equal(b.has_debates, false);
  assert.equal(b.debate_segments.length, 0);
});

test('keeps comments loadable when debate activity fails', async () => {
  const comments = [{ id: 'a' }];

  assert.equal(await load(tables, { Debate: new Error('offline') })(comments), comments);
  const [a] = await load(tables, { DebateSegment: new Error('offline') })(comments);
  assert.equal(a.has_debates, true);
});
