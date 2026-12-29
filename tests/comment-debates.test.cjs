const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function setup() {
  const tables = { Debate: [], DebateSegment: [], Comment: [{ id: 'comment' }] };
  const state = [];
  let stateIndex = 0;
  let nextId = 0;
  const supabase = {
    from(table) {
      let action = 'select';
      let values;
      const filters = [];
      const orders = [];
      const execute = () => {
        if (action === 'insert') {
          const row = { created_at: `2026-01-01T00:00:${String(nextId).padStart(2, '0')}Z`, ...values };
          if (table === 'DebateSegment') row.speaker = { id: row.speaker_id, username: row.speaker_id };
          tables[table].push(row);
          return { data: row, error: null };
        }
        const rows = tables[table].filter((row) => filters.every((filter) => filter(row)));
        if (action === 'update') {
          rows.forEach((row) => Object.assign(row, values));
          return { data: null, error: null };
        }
        rows.sort((a, b) => {
          for (const [field, ascending] of orders) {
            if (a[field] !== b[field]) return (a[field] < b[field] ? -1 : 1) * (ascending ? 1 : -1);
          }
          return 0;
        });
        return { data: rows, error: null };
      };
      const query = {
        select() { return this; },
        insert(row) { action = 'insert'; values = row; return this; },
        update(row) { action = 'update'; values = row; return this; },
        eq(field, value) { filters.push((row) => row[field] === value); return this; },
        in(field, values) { filters.push((row) => values.includes(row[field])); return this; },
        order(field, options) { orders.push([field, options.ascending]); return this; },
        single() { return Promise.resolve(execute()); },
        then(resolve, reject) { return Promise.resolve(execute()).then(resolve, reject); },
      };
      return query;
    },
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'use-debate.ts'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  const mocks = {
    '@/lib/supabase': { supabase },
    'expo-crypto': { randomUUID: () => `id-${++nextId}` },
    react: {
      useState(initial) {
        const index = stateIndex++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => {
          state[index] = typeof value === 'function' ? value(state[index]) : value;
        }];
      },
      useCallback(callback) { return callback; },
      useRef(initial) { return { current: initial }; },
    },
  };
  vm.runInNewContext(code, {
    exports,
    console,
    require(name) {
      if (!(name in mocks)) throw new Error(`Unexpected dependency: ${name}`);
      return mocks[name];
    },
  });
  return {
    tables,
    render() {
      stateIndex = 0;
      return exports.useCommentDebates();
    },
  };
}

test('multiple debates on one comment persist separately and responses target the selected debate', async () => {
  const subject = setup();
  const targetComment = { id: 'comment', post_id: 'post', speaker_id: 'author', speaker: { id: 'author', username: 'author' } };
  const input = { postId: 'post', targetComment, challengerId: 'challenger', text: 'challenge', mediaFilename: null };
  const first = await subject.render().create(input);
  // Not opened yet, so loading must fetch every debate rather than trust a partial cache.
  assert.equal(subject.render().commentDebates.comment, undefined);
  const second = await subject.render().create({ ...input, challengerId: 'other' });

  assert.notEqual(first.id, second.id);
  assert.equal(subject.tables.Debate.length, 2);
  assert.equal(subject.tables.Comment[0].is_debatable, true);

  await subject.render().load('comment');
  let debates = subject.render().commentDebates.comment;
  assert.deepEqual(Array.from(debates, (debate) => debate.id), [first.id, second.id]);
  // Only the first debate's content is downloaded until another is revealed.
  assert.deepEqual(Array.from(debates, (debate) => debate.segments.length), [1, 0]);
  await subject.render().refresh();
  assert.deepEqual(Array.from(subject.render().commentDebates.comment, (debate) => debate.segments.length), [1, 0]);
  assert.equal(await subject.render().loadSegments('comment', second.id), true);
  debates = subject.render().commentDebates.comment;
  assert.deepEqual(Array.from(debates, (debate) => debate.segments.length), [1, 1]);

  await subject.render().submitResponse({
    debate: debates[1], postId: 'post', currentUserId: 'author', text: 'response', mediaFilename: null,
  });
  debates = subject.render().commentDebates.comment;
  assert.deepEqual(Array.from(debates, (debate) => debate.segments.length), [1, 2]);
  assert.equal(subject.tables.DebateSegment[2].debate_id, second.id);
  assert.equal(subject.tables.DebateSegment[2].round_number, 3);

  // Opening again uses the cache; refreshing picks up changes made elsewhere.
  subject.tables.DebateSegment.push({ ...subject.tables.DebateSegment[0], id: 'remote', round_number: 3 });
  await subject.render().load('comment');
  assert.deepEqual(Array.from(subject.render().commentDebates.comment, (debate) => debate.segments.length), [1, 2]);
  await subject.render().refresh();
  assert.deepEqual(Array.from(subject.render().commentDebates.comment, (debate) => debate.segments.length), [2, 2]);
});

test('a comment author still cannot start a debate against their own comment', async () => {
  const subject = setup();
  await assert.rejects(subject.render().create({
    postId: 'post', targetComment: { id: 'comment', speaker_id: 'author' },
    challengerId: 'author', text: 'challenge', mediaFilename: null,
  }), /cannot debate your own comment/);
  assert.equal(subject.tables.Debate.length, 0);
});
