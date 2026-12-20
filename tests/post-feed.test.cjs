const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { QueryClient } = require('@tanstack/react-query');

function setup(tables) {
  const requests = [];
  let failure = null;
  let gate = null;
  const supabase = {
    from(table) {
      const filters = [];
      const orders = [];
      let limit = Infinity;
      let selection = '';
      let requestedIds;
      const builder = {
        select(value) { selection = value; return this; },
        eq(field, value) { filters.push((row) => row[field] === value); return this; },
        is(field, value) {
          if (!field.includes('.')) filters.push((row) => (row[field] ?? null) === value);
          return this;
        },
        not(field, op, value) {
          assert.equal(op, 'is');
          filters.push((row) => (row[field] ?? null) !== value);
          return this;
        },
        in(field, values) {
          if (field === 'id') requestedIds = values;
          filters.push((row) => values.includes(row[field]));
          return this;
        },
        gte(field, value) { filters.push((row) => row[field] >= value); return this; },
        or(value) {
          if (value.startsWith('challenger_id.')) {
            const match = value.match(/^challenger_id\.eq\."([^"]+)",opponent_id\.eq\."([^"]+)"$/);
            assert.ok(match, value);
            filters.push((row) => row.challenger_id === match[1] || row.opponent_id === match[2]);
          } else {
            const match = value.match(/^created_at\.lt\."([^"]+)",and\(created_at\.eq\."[^"]+",id\.lt\."([^"]+)"\)$/);
            assert.ok(match, value);
            filters.push((row) => row.created_at < match[1] || (row.created_at === match[1] && row.id < match[2]));
          }
          return this;
        },
        order(field, options) { orders.push([field, options.ascending]); return this; },
        limit(value) { limit = value; return this; },
        then(resolve, reject) {
          try {
            requests.push({ table, selection, ids: requestedIds });
            if (failure === table) return Promise.resolve({ data: null, error: new Error('test failure') }).then(resolve, reject);
            const rows = (tables[table] ?? []).filter((row) => filters.every((filter) => filter(row)));
            rows.sort((a, b) => {
              for (const [field, ascending] of orders) {
                if (a[field] === b[field]) continue;
                const direction = a[field] < b[field] ? -1 : 1;
                return ascending ? direction : -direction;
              }
              return 0;
            });
            const result = { data: rows.slice(0, limit).map((row) => ({ ...row })), error: null };
            const wait = table === 'Post' && selection.startsWith('*, user:') ? gate : null;
            if (wait) gate = null;
            return (wait ? wait.then(() => result) : Promise.resolve(result)).then(resolve, reject);
          } catch (error) {
            return Promise.reject(error).then(resolve, reject);
          }
        },
      };
      return builder;
    },
  };
  const load = (file, mocks) => {
    const source = fs.readFileSync(path.join(path.dirname(module.filename), '..', file), 'utf8');
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const result = {};
    vm.runInNewContext(code, {
      exports: result,
      require(name) {
        if (!(name in mocks)) throw new Error(`Unexpected dependency: ${name}`);
        return mocks[name];
      },
    });
    return result;
  };
  const postCache = load(path.join('lib', 'post-cache.ts'), {
    '@/lib/supabase': { supabase },
    '@/lib/activity-ranking': { AuthorRecentContentWindowInMs: 30 * 60 * 1000 },
  });
  const profile = load(path.join('hooks', 'use-profile-feed.ts'), {
    '@/lib/post-cache': postCache,
    '@/lib/supabase': { supabase },
    '@tanstack/react-query': { useInfiniteQuery() {}, useQueryClient() {} },
  });
  return {
    postCache, profile, requests, fail: (table) => { failure = table; },
    pauseNextDetails() {
      let release;
      gate = new Promise((resolve) => { release = resolve; });
      return () => release();
    },
  };
}

const time = '2026-01-01T00:00:00.000Z';
const post = (id, fields = {}) => ({
  id, created_at: time, user_id: 'author', parent_id: null, repost_user_id: null,
  text: id, file: '', likes: [], reposts: [], comments: [], ...fields,
});
const ids = (posts) => Array.from(posts, (item) => item.id);

test('home pages do not skip equal timestamps and profile reuses post metadata', async () => {
  const posts = Array.from({ length: 45 }, (_, i) => post(`p${String(i).padStart(2, '0')}`));
  const { postCache, profile, requests } = setup({ Post: posts, Debate: [], Repost: [] });
  const client = new QueryClient();
  const all = [];
  let cursor = null;
  do {
    const page = await postCache.fetchHomeFeedPage(client, 'viewer', cursor);
    all.push(...ids(page.posts));
    cursor = page.next;
  } while (cursor);
  assert.equal(all.length, 45);
  assert.equal(new Set(all).size, 45);

  const detailsBefore = requests.filter((request) => request.selection.startsWith('*, user:')).length;
  const page = await profile.fetchProfileFeedPage(client, 'viewer', 'author', 'Author', 'opinions', null);
  assert.equal(page.posts.length, 20);
  assert.equal(requests.filter((request) => request.selection.startsWith('*, user:')).length, detailsBefore);

  await postCache.invalidatePostRecords(client, 'viewer');
  await postCache.fetchPostRecords(client, 'viewer', [posts[0].id]);
  assert.equal(requests.filter((request) => request.selection.startsWith('*, user:')).length, detailsBefore + 1);
});

test('concurrent feeds share in-flight requests for overlapping posts', async () => {
  const { postCache, requests } = setup({ Post: [post('a'), post('b'), post('c')] });
  const client = new QueryClient();
  await Promise.all([
    postCache.fetchPostRecords(client, 'viewer', ['a', 'b']),
    postCache.fetchPostRecords(client, 'viewer', ['b', 'c']),
  ]);
  const requested = requests.filter((request) => request.selection.startsWith('*, user:'))
    .flatMap((request) => request.ids);
  assert.equal(requested.filter((id) => id === 'b').length, 1);
});

test('an older request cannot overwrite a post after cache invalidation', async () => {
  const posts = [post('a', { text: 'old' })];
  const { postCache, requests, pauseNextDetails } = setup({ Post: posts });
  const client = new QueryClient();
  const release = pauseNextDetails();
  const oldRequest = postCache.fetchPostRecords(client, 'viewer', ['a']);
  while (!requests.some((request) => request.selection.startsWith('*, user:'))) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  posts[0].text = 'new';
  await postCache.invalidatePostRecords(client, 'viewer');
  const fresh = await postCache.fetchPostRecords(client, 'viewer', ['a']);
  assert.equal(fresh[0].text, 'new');
  release();
  const result = await oldRequest;
  assert.equal(result[0].text, 'new');
  assert.equal(client.getQueryData(postCache.postRecordKey('viewer', 'a')).text, 'new');
});

test('profile debates paginate without skipping equal timestamps', async () => {
  const posts = Array.from({ length: 25 }, (_, i) => post(`p${String(i).padStart(2, '0')}`));
  const debates = posts.map((item, i) => ({
    id: `d${String(i).padStart(2, '0')}`, root_post_id: item.id, created_at: time,
    challenger_id: 'author', opponent_id: null,
  }));
  const { profile } = setup({ Post: posts, Debate: debates, Repost: [] });
  const client = new QueryClient();
  const all = [];
  let cursor = null;
  do {
    const page = await profile.fetchProfileFeedPage(client, 'viewer', 'author', 'Author', 'replies', cursor);
    all.push(...ids(page.posts));
    cursor = page.next;
  } while (cursor);
  assert.equal(all.length, 25);
  assert.equal(new Set(all).size, 25);
});

test('reposts merge both representations across pages without duplicates', async () => {
  const roots = Array.from({ length: 30 }, (_, i) => post(`p${String(i).padStart(2, '0')}`));
  const legacy = roots.slice(0, 15).map((root, i) => post(`l${String(i).padStart(2, '0')}`, {
    parent_id: root.id, repost_user_id: 'author',
  }));
  const records = roots.map((root, i) => ({
    id: `r${String(i).padStart(2, '0')}`, post_id: root.id, user_id: 'author', created_at: time,
  }));
  const { profile } = setup({ Post: [...roots, ...legacy], Debate: [], Repost: records });
  const client = new QueryClient();
  const all = [];
  let cursor = null;
  let pages = 0;
  do {
    const page = await profile.fetchProfileFeedPage(client, 'viewer', 'author', 'Author', 'reposts', cursor);
    all.push(...Array.from(page.posts, (item) => item.parent_id || item.id));
    cursor = page.next;
    pages += 1;
    assert.ok(pages < 10, 'pagination did not finish');
  } while (cursor);
  assert.equal(all.length, 30);
  assert.equal(new Set(all).size, 30);
});

test('feed query errors are surfaced', async () => {
  const { postCache, fail } = setup({ Post: [] });
  fail('Post');
  await assert.rejects(postCache.fetchHomeFeedPage(new QueryClient(), 'viewer', null), /test failure/);
});
