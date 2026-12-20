import { supabase } from '@/lib/supabase';
import { AuthorRecentContentWindowInMs } from '@/lib/activity-ranking';
import type { Post } from '@/providers/PostsProvider';
import type { QueryClient } from '@tanstack/react-query';

const POST_CACHE_MS = 30_000;
type InFlight = { generation: number; promise: Promise<void> };
const cacheStates = new WeakMap<QueryClient, {
  generations: Map<string, number>;
  inFlight: Map<string, InFlight>;
}>();

function cacheState(queryClient: QueryClient) {
  let state = cacheStates.get(queryClient);
  if (!state) {
    state = { generations: new Map(), inFlight: new Map() };
    cacheStates.set(queryClient, state);
  }
  return state;
}

export type PostCursor = { createdAt: string; id: string };
export type PostReference = { id: string; created_at: string };

export const postRecordKey = (viewerId: string, postId: string) =>
  ['post-record', viewerId, postId] as const;

export function invalidatePostRecords(queryClient: QueryClient, viewerId: string): Promise<void> {
  const state = cacheState(queryClient);
  state.generations.set(viewerId, (state.generations.get(viewerId) ?? 0) + 1);
  return queryClient.invalidateQueries({ queryKey: ['post-record', viewerId] });
}
export function cachePostRecords(queryClient: QueryClient, viewerId: string, posts: Post[]) {
  for (const post of posts) {
    const key = postRecordKey(viewerId, post.id);
    const previous = queryClient.getQueryData<Post>(key);
    const merged = {
      ...post,
      ...(previous?.locallyCreatedAt !== undefined && post.locallyCreatedAt === undefined
        ? { locallyCreatedAt: previous.locallyCreatedAt }
        : {}),
      ...(previous?.isDebate != null && post.isDebate == null ? { isDebate: previous.isDebate } : {}),
    };
    queryClient.setQueryData<Post>(key, merged);
  }
}

export async function fetchPostRecords(queryClient: QueryClient, viewerId: string, ids: string[]): Promise<Post[]> {
  const uniqueIds = [...new Set(ids)];
  const shared = cacheState(queryClient);
  for (;;) {
    const generation = shared.generations.get(viewerId) ?? 0;
    const missing: string[] = [];
    const waiting = new Set<Promise<void>>();
    for (const id of uniqueIds) {
      const state = queryClient.getQueryState<Post>(postRecordKey(viewerId, id));
      if (state?.data && !state.isInvalidated && Date.now() - state.dataUpdatedAt < POST_CACHE_MS) continue;
      const existing = shared.inFlight.get(JSON.stringify([viewerId, id]));
      if (existing?.generation === generation) waiting.add(existing.promise);
      else missing.push(id);
    }

    if (missing.length) {
      const promise = (async () => {
        const { data, error } = await supabase
          .from('Post')
          .select(
            '*, user:User!user_id(*), repost_user:User!repost_user_id(*), likes:Like(*), reposts:Repost(user_id,post_id), comments:Comment!Comment_post_id_fkey(id,parent_comment_id,created_at)'
          )
          .is('comments.parent_comment_id', null)
          .in('id', missing);
        if (error) throw error;
        if ((shared.generations.get(viewerId) ?? 0) !== generation) return;
        const loaded = (data ?? []) as Post[];
        cachePostRecords(queryClient, viewerId, loaded);
        const loadedIds = new Set(loaded.map((post) => post.id));
        missing.filter((id) => !loadedIds.has(id)).forEach((id) =>
          queryClient.removeQueries({ queryKey: postRecordKey(viewerId, id), exact: true })
        );
      })();
      const flight = { generation, promise };
      for (const id of missing) shared.inFlight.set(JSON.stringify([viewerId, id]), flight);
      const cleanup = () => {
        for (const id of missing) {
          const key = JSON.stringify([viewerId, id]);
          if (shared.inFlight.get(key) === flight) shared.inFlight.delete(key);
        }
      };
      void promise.then(cleanup, cleanup);
      waiting.add(promise);
    }

    await Promise.all(waiting);
    if ((shared.generations.get(viewerId) ?? 0) !== generation) continue;
    return uniqueIds.flatMap((id) => {
      const post = queryClient.getQueryData<Post>(postRecordKey(viewerId, id));
      return post ? [post] : [];
    });
  }
}

export function quotePostgrestValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function postCursorFilter(cursor: PostCursor): string {
  const createdAt = quotePostgrestValue(cursor.createdAt);
  return `created_at.lt.${createdAt},and(created_at.eq.${createdAt},id.lt.${quotePostgrestValue(cursor.id)})`;
}

export function cursorFor(row: PostReference): PostCursor {
  return { createdAt: row.created_at, id: row.id };
}

export async function fetchHomeFeedPage(queryClient: QueryClient, viewerId: string, cursor: PostCursor | null) {
  let query = supabase.from('Post').select('id,created_at')
    .is('parent_id', null)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(21);
  if (cursor) query = query.or(postCursorFilter(cursor));
  const { data, error } = await query;
  if (error) throw error;
  const references = (data ?? []) as PostReference[];
  const rows = references.slice(0, 20);
  return {
    posts: await fetchPostRecords(queryClient, viewerId, rows.map((row) => row.id)),
    next: references.length > 20 && rows.length ? cursorFor(rows[rows.length - 1]) : null,
  };
}

export async function fetchRecentOwnPosts(queryClient: QueryClient, viewerId: string): Promise<Post[]> {
  const cutoff = new Date(Date.now() - AuthorRecentContentWindowInMs).toISOString();
  const posts: Post[] = [];
  let cursor: PostCursor | null = null;
  for (;;) {
    let query = supabase.from('Post').select('id,created_at')
      .eq('user_id', viewerId).is('parent_id', null).is('repost_user_id', null)
      .gte('created_at', cutoff)
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(101);
    if (cursor) query = query.or(postCursorFilter(cursor));
    const { data, error } = await query;
    if (error) throw error;
    const references = (data ?? []) as PostReference[];
    const rows = references.slice(0, 100);
    posts.push(...await fetchPostRecords(queryClient, viewerId, rows.map((row) => row.id)));
    if (references.length <= 100 || !rows.length) return posts;
    cursor = cursorFor(rows[rows.length - 1]);
  }
}
