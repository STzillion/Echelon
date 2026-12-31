import {
  COMMENT_DEBATE_SELECT,
  withDebateActivity,
  type DebateSegmentActivity,
} from '@/lib/comment-debate-activity';
import { supabase } from '@/lib/supabase';
import { User } from '@/providers/PostsProvider';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export type CommentItem = {
  id: string;
  post_id: string;
  speaker_id: string;
  text: string | null;
  file: string | null;
  repost_id?: string | null;
  parent_comment_id?: string | null;
  reply_to_comment_id?: string | null;
  is_debatable: boolean;
  created_at: string;
  speaker?: User;
  likes?: { user_id: string; created_at?: string | null }[];
  reposts?: { user_id: string; created_at?: string | null }[];
  has_debates?: boolean;
  debate_segments?: DebateSegmentActivity[];
};

type CommentCursor = {
  created_at: string;
  id: string;
};

const COMMENT_PAGE_SIZE = 12;
const PRELOADED_REPLIES = 2;
const COMMENT_SELECT =
  `*, speaker:User!speaker_id(id,username,avatar), likes:Like(user_id,created_at), reposts:Repost(user_id,created_at), ${COMMENT_DEBATE_SELECT}`;
// Also brings each comment's first replies, so the first swipes don't wait.
const THREAD_SELECT = `${COMMENT_SELECT}, replies:Comment!parent_comment_id(${COMMENT_SELECT})`;

// Top-level comments come in thread-score order, calculated by the database.
const fetchRankedThreadPage = async (
  postId: string,
  viewerId: string | null,
  asOf: string | null,
  offset: number
) => {
  const { data: ranking, error: rankingError } = await supabase.rpc('ranked_comment_threads', {
    p_post_id: postId,
    p_viewer_id: viewerId,
    p_as_of: asOf,
    p_limit: COMMENT_PAGE_SIZE + 1,
    p_offset: offset,
  });
  if (rankingError) throw rankingError;

  const ranked = (ranking ?? []) as { comment_id: string; reply_count?: number; as_of: string }[];
  const pageRows = ranked.slice(0, COMMENT_PAGE_SIZE);
  const ids = pageRows.map((row) => row.comment_id);
  const replyCounts: Record<string, number> = {};
  pageRows.forEach((row) => {
    if (row.reply_count !== undefined) replyCounts[row.comment_id] = row.reply_count;
  });
  let comments: CommentItem[] = [];
  const replies: Record<string, CommentItem[]> = {};
  if (ids.length) {
    const { data, error } = await supabase
      .from('Comment')
      .select(THREAD_SELECT)
      .in('id', ids)
      .order('created_at', { referencedTable: 'replies', ascending: true })
      .order('id', { referencedTable: 'replies', ascending: true })
      .limit(PRELOADED_REPLIES, { referencedTable: 'replies' });
    if (error) throw error;
    type ThreadRow = CommentItem & { replies?: CommentItem[] };
    const byId = new Map(((data ?? []) as unknown as ThreadRow[]).map((row) => [row.id, row]));
    comments = ids.flatMap((id) => {
      const row = byId.get(id);
      if (!row) return [];
      const { replies: firstReplies, ...comment } = row;
      if (firstReplies?.length) replies[id] = firstReplies.map(withDebateActivity);
      return [withDebateActivity(comment)];
    });
  }

  return {
    comments,
    replies,
    replyCounts,
    asOf: ranked[0]?.as_of ?? asOf,
    nextOffset: offset + ids.length,
    hasMore: ranked.length > COMMENT_PAGE_SIZE,
  };
};

const fetchReplyPage = async (
  postId: string,
  parentCommentId: string,
  cursor: CommentCursor | null
): Promise<{ comments: CommentItem[]; nextCursor: CommentCursor | null; hasMore: boolean }> => {
  let query = supabase
    .from('Comment')
    .select(COMMENT_SELECT)
    .eq('post_id', postId)
    .eq('parent_comment_id', parentCommentId)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(COMMENT_PAGE_SIZE + 1);

  if (cursor) {
    query = query.or(
      `created_at.gt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.gt.${cursor.id})`
    );
  }

  const { data, error } = await query;
  if (error) throw error;

  const rows = (data ?? []) as unknown as CommentItem[];
  const hasMore = rows.length > COMMENT_PAGE_SIZE;
  const comments = hasMore ? rows.slice(0, COMMENT_PAGE_SIZE) : rows;
  const lastComment = comments[comments.length - 1];

  return {
    comments: comments.map(withDebateActivity),
    nextCursor: lastComment ? { created_at: lastComment.created_at, id: lastComment.id } : cursor,
    hasMore,
  };
};

export const useComments = (postId?: string, viewerId?: string) => {
  const [topLevelComments, setTopLevelComments] = useState<CommentItem[]>([]);
  const [threadReplies, setThreadReplies] = useState<Record<string, CommentItem[]>>({});
  const [commentCount, setCommentCount] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMoreTopLevel, setIsLoadingMoreTopLevel] = useState(false);
  const [loadingThreads, setLoadingThreads] = useState<Record<string, boolean>>({});
  const [threadErrors, setThreadErrors] = useState<Record<string, Error | null>>({});
  const [hasMoreTopLevel, setHasMoreTopLevel] = useState(true);
  const [threadHasMore, setThreadHasMore] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<Error | null>(null);
  const [replyCounts, setReplyCounts] = useState<Record<string, number>>({});

  const topPage = useRef<{ offset: number; asOf: string | null }>({ offset: 0, asOf: null });
  const viewerIdRef = useRef(viewerId);
  const topHasMore = useRef(true);
  const topLoading = useRef(new Set<string>());
  const threadCursors = useRef<Record<string, CommentCursor | null>>({});
  const threadHasMoreRef = useRef<Record<string, boolean>>({});
  const threadLoading = useRef(new Map<string, Promise<CommentItem[]>>());
  const knownCommentIds = useRef(new Set<string>());
  const currentPostId = useRef(postId);

  const loadTopLevel = useCallback(async (reset = false, preserveThreadPages = false) => {
    if (!postId || topLoading.current.has(postId)) return 0;
    if (!reset && !topHasMore.current) return 0;

    topLoading.current.add(postId);
    if (reset) {
      topPage.current = { offset: 0, asOf: null };
      topHasMore.current = true;
      if (!preserveThreadPages) {
        knownCommentIds.current.clear();
        threadCursors.current = {};
        threadHasMoreRef.current = {};
        threadLoading.current.clear();
        setThreadErrors({});
        setThreadReplies({});
        setThreadHasMore({});
        setReplyCounts({});
      }
      setTopLevelComments([]);
      setHasMoreTopLevel(true);
      setIsLoading(true);
      setError(null);
    } else {
      setIsLoadingMoreTopLevel(true);
    }
    setError(null);

    try {
      const [page, countResult] = await Promise.all([
        fetchRankedThreadPage(postId, viewerIdRef.current ?? null, topPage.current.asOf, topPage.current.offset),
        reset
          ? supabase
            .from('Comment')
            .select('id', { count: 'exact', head: true })
            .eq('post_id', postId)
            .is('parent_comment_id', null)
          : Promise.resolve(null),
      ]);

      if (currentPostId.current !== postId) return 0;
      if (countResult?.error) throw countResult.error;

      topPage.current = { offset: page.nextOffset, asOf: page.asOf };
      topHasMore.current = page.hasMore;
      setHasMoreTopLevel(page.hasMore);
      setReplyCounts((current) => ({ ...current, ...page.replyCounts }));
      page.comments.forEach((comment) => knownCommentIds.current.add(comment.id));

      const moreReplies: Record<string, boolean> = {};
      Object.entries(page.replyCounts).forEach(([rootId, count]) => {
        const preloaded = page.replies[rootId] ?? [];
        const hasMore = count > preloaded.length;
        // Later batches continue after the preloaded replies.
        if (!Object.prototype.hasOwnProperty.call(threadCursors.current, rootId)) {
          const last = preloaded[preloaded.length - 1];
          if (last) threadCursors.current[rootId] = { created_at: last.created_at, id: last.id };
        } else if (!hasMore) {
          return;
        }
        threadHasMoreRef.current[rootId] = hasMore;
        moreReplies[rootId] = hasMore;
      });
      setThreadHasMore((current) => ({ ...current, ...moreReplies }));
      const preloadedThreads = Object.entries(page.replies);
      preloadedThreads.forEach(([, replies]) =>
        replies.forEach((reply) => knownCommentIds.current.add(reply.id))
      );
      setThreadReplies((current) => {
        const next = { ...current };
        preloadedThreads.forEach(([rootId, replies]) => {
          const fresh = new Map(replies.map((reply) => [reply.id, reply]));
          const existing = (current[rootId] ?? []).map((reply) => {
            const updated = fresh.get(reply.id);
            fresh.delete(reply.id);
            return updated ?? reply;
          });
          next[rootId] = [...existing, ...fresh.values()];
        });
        return next;
      });

      setTopLevelComments((current) => {
        // A comment opened by a link may already be listed; move it to its ranked place.
        const pageIds = new Set(page.comments.map((comment) => comment.id));
        const base = reset ? [] : current.filter((comment) => !pageIds.has(comment.id));
        return [...base, ...page.comments];
      });
      if (countResult) setCommentCount(countResult.count ?? 0);
      return page.comments.length;
    } catch (cause) {
      const loadError = cause instanceof Error ? cause : new Error(String(cause));
      setError(loadError);
      console.error('Error loading comments:', loadError);
      return 0;
    } finally {
      topLoading.current.delete(postId);
      if (currentPostId.current === postId) {
        setIsLoading(false);
        setIsLoadingMoreTopLevel(false);
      }
    }
  }, [postId]);

  // Resolves to the replies that were fetched. Callers during a request share it.
  const loadMoreThreadReplies = useCallback((threadRootId: string, onlyIfUnloaded = false): Promise<CommentItem[]> => {
    const pending = threadLoading.current.get(threadRootId);
    if (pending) return pending;
    if (!postId || threadHasMoreRef.current[threadRootId] === false) return Promise.resolve([]);
    if (onlyIfUnloaded && Object.prototype.hasOwnProperty.call(threadCursors.current, threadRootId)) {
      return Promise.resolve([]);
    }

    setLoadingThreads((current) => ({ ...current, [threadRootId]: true }));
    setThreadErrors((current) => ({ ...current, [threadRootId]: null }));
    const request = (async () => {
      try {
        const page = await fetchReplyPage(postId, threadRootId, threadCursors.current[threadRootId] ?? null);
        if (currentPostId.current !== postId) return [];

        threadCursors.current[threadRootId] = page.nextCursor;
        threadHasMoreRef.current[threadRootId] = page.hasMore;
        setThreadHasMore((current) => ({ ...current, [threadRootId]: page.hasMore }));
        page.comments.forEach((comment) => knownCommentIds.current.add(comment.id));
        setThreadReplies((current) => {
          const existing = current[threadRootId] ?? [];
          const knownIds = new Set(existing.map((comment) => comment.id));
          return {
            ...current,
            [threadRootId]: [...existing, ...page.comments.filter((comment) => !knownIds.has(comment.id))],
          };
        });
        return page.comments;
      } catch (cause) {
        const loadError = cause instanceof Error ? cause : new Error(String(cause));
        setThreadErrors((current) => ({ ...current, [threadRootId]: loadError }));
        console.error(`Error loading replies for comment ${threadRootId}:`, loadError);
        return [];
      } finally {
        threadLoading.current.delete(threadRootId);
        setLoadingThreads((current) => ({ ...current, [threadRootId]: false }));
      }
    })();
    threadLoading.current.set(threadRootId, request);
    return request;
  }, [postId]);

  useEffect(() => {
    viewerIdRef.current = viewerId;
  }, [viewerId]);

  useEffect(() => {
    currentPostId.current = postId;
    void Promise.resolve().then(() => {
      if (postId) return loadTopLevel(true);
      setTopLevelComments([]);
      setThreadReplies({});
      setCommentCount(0);
      setHasMoreTopLevel(false);
      setThreadErrors({});
    });
  }, [postId, loadTopLevel]);

  const updateComment = useCallback((commentId: string, update: (comment: CommentItem) => CommentItem) => {
    setTopLevelComments((current) =>
      current.map((comment) => comment.id === commentId ? update(comment) : comment)
    );
    setThreadReplies((current) => Object.fromEntries(
      Object.entries(current).map(([threadId, comments]) => [
        threadId,
        comments.map((comment) => comment.id === commentId ? update(comment) : comment),
      ])
    ));
  }, []);

  const addComment = useCallback((comment: CommentItem, incrementCount = true) => {
    if (knownCommentIds.current.has(comment.id)) return;
    knownCommentIds.current.add(comment.id);

    if (comment.parent_comment_id) {
      const threadRootId = comment.parent_comment_id;
      if (incrementCount) {
        setReplyCounts((current) => current[threadRootId] === undefined
          ? current
          : { ...current, [threadRootId]: current[threadRootId] + 1 });
      }
      setThreadReplies((current) => {
        const replies = current[threadRootId] ?? [];
        if (replies.some((item) => item.id === comment.id)) return current;
        return {
          ...current,
          [threadRootId]: [...replies, comment].sort((a, b) =>
            a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
          ),
        };
      });
    } else {
      if (incrementCount) setReplyCounts((current) => ({ ...current, [comment.id]: 0 }));
      setTopLevelComments((current) => {
        if (current.some((item) => item.id === comment.id)) return current;
        // Newly posted comments go first; ones fetched for a link wait at the end.
        return incrementCount ? [comment, ...current] : [...current, comment];
      });
    }
    if (incrementCount) setCommentCount((count) => count + 1);
  }, []);

  const loadCommentPath = useCallback(async (commentId: string): Promise<CommentItem[]> => {
    if (!postId) return [];

    const path: CommentItem[] = [];
    const visited = new Set<string>();
    let nextCommentId: string | null = commentId;

    while (nextCommentId && !visited.has(nextCommentId)) {
      visited.add(nextCommentId);
      const { data: comment, error: fetchError } = await supabase
        .from('Comment')
        .select(COMMENT_SELECT)
        .eq('post_id', postId)
        .eq('id', nextCommentId)
        .maybeSingle();

      if (fetchError) throw fetchError;
      if (!comment) throw new Error(`Could not find comment ${nextCommentId}.`);

      const item: CommentItem = withDebateActivity(comment as unknown as CommentItem);
      path.push(item);
      nextCommentId = item.parent_comment_id ?? null;
    }

    if (nextCommentId) throw new Error('A cycle was found in the comment reply chain.');
    const orderedPath = path.reverse();
    // Load the thread's earlier replies first so the target keeps its place among them.
    if (orderedPath.length > 1) await loadMoreThreadReplies(orderedPath[0].id);
    orderedPath.forEach((comment) => addComment(comment, false));
    return orderedPath;
  }, [addComment, loadMoreThreadReplies, postId]);

  // How many replies each thread has that haven't been downloaded yet.
  const unloadedReplies = useMemo(
    () => Object.fromEntries(Object.entries(replyCounts).flatMap(([rootId, count]) => {
      const missing = count - (threadReplies[rootId]?.length ?? 0);
      return missing > 0 && threadHasMore[rootId] !== false ? [[rootId, missing] as const] : [];
    })),
    [replyCounts, threadReplies, threadHasMore]
  );

  const data = useMemo(
    () => [...topLevelComments, ...Object.values(threadReplies).flat()],
    [topLevelComments, threadReplies]
  );

  const refetch = useCallback(async () => {
    const loadedCount = topLevelComments.length;
    let restoredCount = await loadTopLevel(true, true);

    while (restoredCount < loadedCount && topHasMore.current) {
      const nextCount = await loadTopLevel(false);
      if (!nextCount) break;
      restoredCount += nextCount;
    }
  }, [loadTopLevel, topLevelComments.length]);

  return {
    data,
    topLevelComments,
    threadReplies,
    threadErrors,
    replyCounts,
    unloadedReplies,
    commentCount,
    isLoading,
    isLoadingMoreTopLevel,
    hasMoreTopLevel,
    isThreadLoading: (threadRootId: string) => Boolean(loadingThreads[threadRootId]),
    threadHasMore: (threadRootId: string) => threadHasMore[threadRootId] !== false,
    loadMoreTopLevel: () => loadTopLevel(false),
    loadMoreThreadReplies,
    loadCommentPath,
    addComment,
    updateComment,
    error,
    refetch,
  };
};
