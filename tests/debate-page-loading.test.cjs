const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(path.dirname(module.filename), '..', 'screens', 'tabs', 'home', 'mainDebate.tsx'), 'utf8');
const sourceFile = ts.createSourceFile('mainDebate.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let loadExpression;
function findLoader(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(sourceFile) === 'loadDebateData') {
    loadExpression = node.initializer;
  }
  ts.forEachChild(node, findLoader);
}
findLoader(sourceFile);
assert.ok(loadExpression, 'Debate page loader not found');
const code = ts.transpileModule(`loadScreen = ${loadExpression.getText(sourceFile)};`, {
  compilerOptions: { target: ts.ScriptTarget.ES2020 },
}).outputText;

function setup({ postId, posts, debateResult, waitForDebate = false, failKind }) {
  const calls = [];
  const state = {};
  const errors = [];
  let releaseDebate;
  const debateGate = waitForDebate ? new Promise((resolve) => { releaseDebate = resolve; }) : Promise.resolve();
  const supabase = {
    from(table) {
      const filters = {};
      let kind;
      const query = {
        select() { return this; },
        eq(field, value) { filters[field] = value; return this; },
        is() { kind = 'thread-posts'; return this; },
        not() { kind = 'post-reposts'; return this; },
        order() { return this; },
        maybeSingle() {
          calls.push({ kind: 'root-post', id: filters.id });
          return Promise.resolve({ data: posts[filters.id] ?? null, error: null });
        },
        then(resolve, reject) {
          const queryKind = table === 'Repost' ? 'legacy-reposts' : kind;
          calls.push({ kind: queryKind, id: filters.parent_id ?? filters.post_id });
          if (queryKind === failKind) return Promise.reject(new Error('request failed')).then(resolve, reject);
          const data = queryKind === 'thread-posts'
            ? [{ id: 'reply', user_id: 'author', user: { username: 'Author' }, repost_user_id: null }]
            : queryKind === 'post-reposts'
              ? [{ repost_user_id: 'viewer' }, { repost_user_id: 'second' }]
              : [{ user_id: 'viewer' }];
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
  const context = {
    loadScreen: null, postId, debateId: 'debate', currentUser: { id: 'viewer' }, supabase,
    async loadDebate(id) {
      calls.push({ kind: 'debate', id });
      await debateGate;
      return debateResult;
    },
    setLoading: (value) => { state.loading = value; },
    setRootPost: (value) => { state.root = value; },
    setCommentCount: (value) => { state.commentCount = value; },
    setRepostCount: (value) => { state.repostCount = value; },
    setIsReposted: (value) => { state.isReposted = value; },
    setExchanges: (value) => { state.exchanges = value; },
    setOpVotes: (value) => { state.opVotes = value; },
    setChallengerVotes: (value) => { state.challengerVotes = value; },
    console: { warn() {}, error: (...args) => errors.push(args) },
  };
  vm.runInNewContext(code, context);
  return { load: context.loadScreen, calls, state, errors, releaseDebate };
}

const post = (id, fields = {}) => ({
  id, user_id: 'author', user: { username: 'Author' }, text: 'Post',
  likes: [], ...fields,
});
const activeDebate = {
  debate: { id: 'debate', root_post_id: 'root', challenger_id: 'challenger' },
  targetComment: null,
  segments: [{ id: 'segment', speaker_id: 'challenger', side: 'challenger', round_number: 2 }],
};

test('starts independent root-post requests before the debate finishes', async () => {
  const subject = setup({ postId: 'root', posts: { root: post('root') }, debateResult: activeDebate, waitForDebate: true });
  const loading = subject.load();
  await new Promise((resolve) => setImmediate(resolve));
  const started = subject.calls.filter((call) => call.kind !== 'root-post').map((call) => call.kind);
  subject.releaseDebate();
  await loading;

  assert.deepEqual(started.sort(), ['debate', 'legacy-reposts', 'post-reposts', 'thread-posts']);
  assert.equal(subject.errors.length, 0);
  assert.equal(subject.state.commentCount, 1);
  assert.equal(subject.state.repostCount, 2);
  assert.equal(subject.state.isReposted, true);
  assert.deepEqual(Array.from(subject.state.exchanges, (item) => item.id), ['root', 'segment']);
  assert.equal(subject.state.loading, false);
});

test('waits for the debate to finish before ending a failed parallel load', async () => {
  const subject = setup({
    postId: 'root', posts: { root: post('root') }, debateResult: activeDebate,
    waitForDebate: true, failKind: 'thread-posts',
  });
  const loading = subject.load();
  await new Promise((resolve) => setImmediate(resolve));
  const loadingBeforeDebateFinishes = subject.state.loading;
  subject.releaseDebate();
  await loading;

  assert.equal(loadingBeforeDebateFinishes, true);
  assert.equal(subject.errors.length, 1);
  assert.equal(subject.state.loading, false);
});

test('resolves a repost before loading the original post’s related data', async () => {
  const subject = setup({
    postId: 'repost',
    posts: { repost: post('repost', { parent_id: 'original', repost_user_id: 'viewer' }), original: post('original') },
    debateResult: activeDebate,
  });
  await subject.load();
  assert.equal(subject.errors.length, 0);
  assert.equal(subject.state.root.id, 'original');
  assert.equal(subject.calls.find((call) => call.kind === 'debate').id, 'original');
  assert.ok(subject.calls.filter((call) => call.kind.endsWith('reposts') || call.kind === 'thread-posts')
    .every((call) => call.id === 'original'));
});

test('loads related data after resolving the target of a comment-rooted debate', async () => {
  const subject = setup({
    postId: undefined,
    posts: { target: post('target') },
    debateResult: {
      debate: { id: 'debate', root_comment_id: 'comment' },
      targetComment: { post_id: 'target' },
      segments: [],
    },
  });
  await subject.load();
  assert.equal(subject.errors.length, 0);
  assert.equal(subject.state.root.id, 'target');
  assert.ok(subject.calls.filter((call) => call.kind.endsWith('reposts') || call.kind === 'thread-posts')
    .every((call) => call.id === 'target'));
  assert.deepEqual(Array.from(subject.state.exchanges, (item) => item.id), ['reply']);
});
