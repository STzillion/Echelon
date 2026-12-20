import { cursorFor, fetchPostRecords, postCursorFilter, quotePostgrestValue, type PostCursor } from '@/lib/post-cache';
import { supabase } from '@/lib/supabase';
import type { Post } from '@/providers/PostsProvider';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';

export type ProfileFeedTab = 'opinions' | 'replies' | 'reposts';

type DebateRow = {
  id: string;
  root_post_id: string;
  created_at: string;
  challenger_id: string;
  opponent_id: string | null;
  challenger_text?: string | null;
  challenger?: { id: string; username: string; avatar?: string };
  opponent?: { id: string; username: string; avatar?: string };
};
type LegacyRow = { id: string; parent_id: string | null; created_at: string };
type RepostRow = { id: string; post_id: string; created_at: string };
type LegacyRepost = { id: string; parent_id: string; repost_user_id: string; created_at: string };
type RepostCursor = {
  legacy: PostCursor | null;
  records: PostCursor | null;
  legacyDone: boolean;
  recordsDone: boolean;
  seen: string[];
};
type FeedCursor = PostCursor | RepostCursor | null;
type ProfilePage = {
  posts: Post[];
  originals: Post[];
  debates: DebateRow[];
  legacyReposts: LegacyRepost[];
  next: FeedCursor;
};

const PAGE_SIZE = 20;

async function fetchLegacyReposts(parentIds: string[], userId?: string): Promise<LegacyRepost[]> {
  const reposts: LegacyRepost[] = [];
  let cursor: PostCursor | null = null;
  for (;;) {
    let query = supabase.from('Post').select('id,parent_id,repost_user_id,created_at')
      .in('parent_id', parentIds).not('repost_user_id', 'is', null)
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(100);
    if (userId) query = query.eq('repost_user_id', userId);
    if (cursor) query = query.or(postCursorFilter(cursor));
    const { data, error } = await query;
    if (error) throw error;
    const rows = (data ?? []) as LegacyRepost[];
    if (!rows.length) return reposts;
    reposts.push(...rows);
    cursor = cursorFor(rows[rows.length - 1]);
  }
}

export async function fetchProfileFeedPage(
  queryClient: ReturnType<typeof useQueryClient>,
  viewerId: string,
  userId: string,
  username: string,
  tab: ProfileFeedTab,
  cursor: FeedCursor
): Promise<ProfilePage> {
  let posts: Post[] = [];
  let next: FeedCursor = null;

  if (tab === 'opinions') {
    let query = supabase.from('Post').select('id,created_at')
      .eq('user_id', userId).is('parent_id', null).is('repost_user_id', null)
      .order('created_at', { ascending: false }).order('id', { ascending: false })
      .limit(PAGE_SIZE + 1);
    if (cursor && 'createdAt' in cursor) query = query.or(postCursorFilter(cursor));
    const { data, error } = await query;
    if (error) throw error;
    const rows = (data ?? []) as { id: string; created_at: string }[];
    const pageRows = rows.slice(0, PAGE_SIZE);
    posts = await fetchPostRecords(queryClient, viewerId, pageRows.map((row) => row.id));
    next = rows.length > PAGE_SIZE && pageRows.length ? cursorFor(pageRows[pageRows.length - 1]) : null;
  } else if (tab === 'replies') {
    let query = supabase.from('Debate').select('id,root_post_id,created_at')
      .or(`challenger_id.eq.${quotePostgrestValue(userId)},opponent_id.eq.${quotePostgrestValue(userId)}`)
      .not('root_post_id', 'is', null)
      .order('created_at', { ascending: false }).order('id', { ascending: false })
      .limit(PAGE_SIZE + 1);
    if (cursor && 'createdAt' in cursor) query = query.or(postCursorFilter(cursor));
    const { data, error } = await query;
    if (error) throw error;
    const rows = (data ?? []) as { id: string; root_post_id: string; created_at: string }[];
    const pageRows = rows.slice(0, PAGE_SIZE);
    posts = await fetchPostRecords(queryClient, viewerId, pageRows.map((row) => row.root_post_id));
    next = rows.length > PAGE_SIZE && pageRows.length ? cursorFor(pageRows[pageRows.length - 1]) : null;
  } else {
    const current: RepostCursor = cursor && 'legacy' in cursor
      ? { ...cursor, seen: [...cursor.seen] }
      : { legacy: null, records: null, legacyDone: false, recordsDone: false, seen: [] };
    const seen = new Set(current.seen);

    while (posts.length < PAGE_SIZE && (!current.legacyDone || !current.recordsDone)) {
      let legacyQuery = supabase.from('Post').select('id,parent_id,created_at')
        .eq('repost_user_id', userId)
        .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(PAGE_SIZE + 1);
      if (current.legacy) legacyQuery = legacyQuery.or(postCursorFilter(current.legacy));
      let recordsQuery = supabase.from('Repost').select('id,post_id,created_at')
        .eq('user_id', userId).not('post_id', 'is', null)
        .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(PAGE_SIZE + 1);
      if (current.records) recordsQuery = recordsQuery.or(postCursorFilter(current.records));
      const [legacyResult, recordsResult] = await Promise.all([
        current.legacyDone ? Promise.resolve({ data: [], error: null }) : legacyQuery,
        current.recordsDone ? Promise.resolve({ data: [], error: null }) : recordsQuery,
      ]);
      if (legacyResult.error) throw legacyResult.error;
      if (recordsResult.error) throw recordsResult.error;
      const legacyRows = (legacyResult.data ?? []) as LegacyRow[];
      const recordRows = (recordsResult.data ?? []) as RepostRow[];
      if (!legacyRows.length) current.legacyDone = true;
      if (!recordRows.length) current.recordsDone = true;

      const parentIds = [...new Set([
        ...legacyRows.map((row) => row.parent_id).filter((id): id is string => Boolean(id)),
        ...recordRows.map((row) => row.post_id),
      ])];
      const oldestLegacyByParent = new Map<string, string>();
      if (parentIds.length) {
        const rows = await fetchLegacyReposts(parentIds, userId);
        for (const row of rows) {
          oldestLegacyByParent.set(row.parent_id, row.id);
        }
      }

      const candidates: ({ kind: 'legacy'; row: LegacyRow } | { kind: 'record'; row: RepostRow })[] = [];
      let legacyIndex = 0;
      let recordIndex = 0;
      while (legacyIndex < legacyRows.length || recordIndex < recordRows.length) {
        const legacy = legacyRows[legacyIndex];
        const record = recordRows[recordIndex];
        if (legacy && (!record || legacy.created_at >= record.created_at)) {
          candidates.push({ kind: 'legacy', row: legacy });
          legacyIndex += 1;
        } else if (record) {
          candidates.push({ kind: 'record', row: record });
          recordIndex += 1;
        }
      }
      const selected: typeof candidates = [];
      for (const candidate of candidates) {
        if (posts.length + selected.length >= PAGE_SIZE) break;
        if (candidate.kind === 'legacy') {
          current.legacy = cursorFor(candidate.row);
          const rootId = candidate.row.parent_id ?? candidate.row.id;
          if (candidate.row.parent_id && oldestLegacyByParent.get(rootId) !== candidate.row.id) continue;
          if (seen.has(rootId)) continue;
          seen.add(rootId);
        } else {
          current.records = cursorFor(candidate.row);
          if (oldestLegacyByParent.has(candidate.row.post_id) || seen.has(candidate.row.post_id)) continue;
          seen.add(candidate.row.post_id);
        }
        selected.push(candidate);
      }
      const loaded = await fetchPostRecords(queryClient, viewerId, selected.map((candidate) =>
        candidate.kind === 'legacy' ? candidate.row.id : candidate.row.post_id
      ));
      const byId = new Map(loaded.map((post) => [post.id, post]));
      for (const candidate of selected) {
        const post = byId.get(candidate.kind === 'legacy' ? candidate.row.id : candidate.row.post_id);
        if (!post) continue;
        posts.push(candidate.kind === 'legacy' ? post : {
          ...post,
          repost_user_id: userId,
          repost_user: { id: userId, username },
          created_at: candidate.row.created_at,
        });
      }
    }
    current.seen = [...seen];
    next = current.legacyDone && current.recordsDone ? null : current;
  }

  const rootIds = [...new Set(posts.map((post) => post.parent_id || post.id))];
  const originals = await fetchPostRecords(queryClient, viewerId, rootIds);
  if (!rootIds.length) return { posts, originals, debates: [], legacyReposts: [], next };

  const [debatesResult, legacyReposts] = await Promise.all([
    supabase.from('Debate')
      .select('*, challenger:User!challenger_id(*), opponent:User!opponent_id(*)')
      .or(`challenger_id.eq.${quotePostgrestValue(userId)},opponent_id.eq.${quotePostgrestValue(userId)}`).in('root_post_id', rootIds),
    fetchLegacyReposts(rootIds),
  ]);
  if (debatesResult.error) throw debatesResult.error;
  return {
    posts,
    originals,
    debates: (debatesResult.data ?? []) as DebateRow[],
    legacyReposts,
    next,
  };
}

export function useProfileFeed(viewerId: string, userId: string | undefined, username: string, tab: ProfileFeedTab) {
  const queryClient = useQueryClient();
  return useInfiniteQuery({
    queryKey: ['feed', viewerId, 'profile', userId, username, tab],
    enabled: Boolean(userId),
    initialPageParam: null as FeedCursor,
    queryFn: ({ pageParam }) => {
      if (!userId) throw new Error('Cannot load a profile feed without a user ID.');
      return fetchProfileFeedPage(queryClient, viewerId, userId, username, tab, pageParam);
    },
    getNextPageParam: (lastPage) => lastPage.next ?? undefined,
    staleTime: 30_000,
  });
}
