const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function setup(rows, failure = null) {
  const requests = [];
  let queryOptions;
  const supabase = {
    from(table) {
      assert.equal(table, 'Followers');
      const request = { orders: [] };
      requests.push(request);
      const builder = {
        select(value) { request.selection = value; return this; },
        eq(field, value) { request.field = field; request.value = value; return this; },
        order(field, options) { request.orders.push({ field, ascending: options.ascending }); return this; },
        limit(value) { request.limit = value; return this; },
        or(value) { request.cursor = value; return this; },
        overrideTypes() { return this; },
        then(resolve, reject) {
          if (failure) return Promise.resolve({ data: null, error: failure }).then(resolve, reject);
          let selected = rows.filter((row) => row[request.field] === request.value);
          if (request.cursor) {
            const match = request.cursor.match(/^created_at\.lt\."([^"]+)",and\(created_at\.eq\."[^"]+",id\.lt\."([^"]+)"\)$/);
            assert.ok(match);
            selected = selected.filter((row) => row.created_at < match[1] ||
              (row.created_at === match[1] && row.id < match[2]));
          }
          selected = [...selected].sort((a, b) =>
            b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id)
          );
          const data = selected.slice(0, request.limit).map((row) => ({
            ...row,
            profile: row[request.field === 'user_id' ? 'followerProfile' : 'userProfile'] ?? null,
          }));
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  function load(file, mocks) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const loaded = {};
    vm.runInNewContext(code, {
      exports: loaded,
      require(name) {
        if (!(name in mocks)) throw new Error(`Unexpected dependency: ${name}`);
        return mocks[name];
      },
    });
    return loaded;
  }
  const postCache = load(path.join('lib', 'post-cache.ts'), {
    '@/lib/supabase': { supabase },
    '@/lib/activity-ranking': { AuthorRecentContentWindowInMs: 30 * 60 * 1000 },
  });
  const followers = load(path.join('hooks', 'use-followers.ts'), {
    '@/lib/post-cache': postCache,
    '@/lib/supabase': { supabase },
    '@/providers/AuthProvider': { useAuth: () => ({ user: { id: 'viewer' } }) },
    '@tanstack/react-query': { useInfiniteQuery: (options) => { queryOptions = options; return options; } },
  });
  return { ...followers, requests, getOptions: () => queryOptions };
}

function row(id, userId, followerId) {
  return {
    id,
    user_id: userId,
    follower_id: followerId,
    created_at: '2026-12-20T12:00:00Z',
    followerProfile: { id: followerId, username: followerId, avatar: null },
    userProfile: { id: userId, username: userId, avatar: null },
  };
}

test('paginates followers without skipping ties and selects follower profiles', async () => {
  const rows = Array.from({ length: 25 }, (_, i) => row(String(i).padStart(2, '0'), 'target', `follower-${i}`));
  const subject = setup(rows);
  const first = await subject.fetchFollowersPage('target', 'followers', null);
  const second = await subject.fetchFollowersPage('target', 'followers', first.next);
  assert.equal(first.relationships.length, 20);
  assert.equal(second.relationships.length, 5);
  assert.equal(second.next, null);
  assert.equal(new Set([...first.relationships, ...second.relationships].map((item) => item.id)).size, 25);
  assert.equal(first.relationships[0].profileId, 'follower-24');
  assert.equal(first.relationships[0].profile.id, 'follower-24');
  assert.equal(subject.requests[0].field, 'user_id');
  assert.match(subject.requests[0].selection, /profile:User!follower_id/);
  assert.equal(subject.requests[0].limit, 21);
});

test('queries following independently and preserves unavailable profile IDs', async () => {
  const missing = row('02', 'followed-2', 'target');
  missing.userProfile = null;
  const subject = setup([row('01', 'followed-1', 'target'), missing, row('03', 'target', 'other')]);
  const page = await subject.fetchFollowersPage('target', 'following', null);
  assert.equal(page.relationships.length, 2);
  assert.equal(page.relationships[0].profileId, 'followed-2');
  assert.equal(page.relationships[0].profile, null);
  assert.equal(page.relationships[1].profile.id, 'followed-1');
  assert.equal(subject.requests[0].field, 'follower_id');
  assert.match(subject.requests[0].selection, /profile:User!user_id/);
});

test('exposes viewer-scoped query state and propagates database errors', async () => {
  const failure = new Error('Database error');
  const subject = setup([], failure);
  subject.useFollowers('target', 'followers');
  const options = subject.getOptions();
  assert.deepEqual(Array.from(options.queryKey), ['followers', 'viewer', 'target', 'followers']);
  assert.equal(options.enabled, true);
  await assert.rejects(options.queryFn({ pageParam: null }), failure);
  subject.useFollowers(undefined, 'following');
  assert.equal(subject.getOptions().enabled, false);
});
