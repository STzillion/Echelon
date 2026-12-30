const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

test('lists threads in database rank order and pages with the same ranking time', async () => {
  const calls = [];
  const pages = [
    Array.from({ length: 13 }, (_, index) => `c${index}`),
    ['c12'],
  ];
  const state = [];
  let stateIndex = 0;
  const refs = [];
  let refIndex = 0;
  const supabase = {
    rpc: async (name, args) => {
      calls.push(args);
      return { data: pages[calls.length - 1].map((comment_id) => ({ comment_id, as_of: 'ranked-at' })), error: null };
    },
    from: () => ({
      select() { return this; },
      // Rows come back in a different order than they were ranked.
      in: async (field, ids) => ({ data: [...ids].reverse().map((id) => ({ id })), error: null }),
    }),
  };
  const mocks = {
    '@/lib/supabase': { supabase },
    '@/lib/comment-debate-activity': { COMMENT_DEBATE_SELECT: '', withDebateActivity: (row) => row },
    '@/providers/PostsProvider': {},
    react: {
      useState(initial) {
        const index = stateIndex++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => {
          state[index] = typeof value === 'function' ? value(state[index]) : value;
        }];
      },
      useRef(initial) { return refs[refIndex++] ??= { current: initial }; },
      useCallback: (callback) => callback,
      useMemo: (create) => create(),
      useEffect() {},
    },
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'use-comments.ts'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, console, require: (name) => mocks[name] });
  const render = () => {
    stateIndex = 0;
    refIndex = 0;
    return exports.useComments('post', 'viewer');
  };
  const ids = () => Array.from(render().topLevelComments, (comment) => comment.id);

  await render().loadMoreTopLevel();
  assert.deepEqual(ids(), pages[0].slice(0, 12));

  render().addComment({ id: 'mine' });
  await render().loadMoreTopLevel();
  assert.deepEqual(ids(), ['mine', ...pages[0].slice(0, 12), 'c12']);
  assert.equal(calls[0].p_as_of, null);
  assert.equal(calls[1].p_as_of, 'ranked-at');
  assert.equal(calls[1].p_offset, 12);
  assert.equal(render().hasMoreTopLevel, false);
});
