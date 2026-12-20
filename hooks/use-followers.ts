import { cursorFor, postCursorFilter, type PostCursor } from '@/lib/post-cache';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/providers/AuthProvider';
import { useInfiniteQuery } from '@tanstack/react-query';

export type FollowDirection = 'followers' | 'following';

type FollowProfile = {
  id: string;
  username: string;
  avatar: string | null;
};

type FollowRow = {
  id: string;
  user_id: string;
  follower_id: string;
  created_at: string;
  profile: FollowProfile | null;
};

export type FollowRelationship = {
  id: string;
  profileId: string;
  createdAt: string;
  profile: FollowProfile | null;
};

const PAGE_SIZE = 20;

export async function fetchFollowersPage(userId: string, direction: FollowDirection, cursor: PostCursor | null) {
  const isFollowers = direction === 'followers';
  let query = supabase.from('Followers')
    .select(`id,user_id,follower_id,created_at,profile:User!${isFollowers ? 'follower_id' : 'user_id'}(id,username,avatar)`)
    .eq(isFollowers ? 'user_id' : 'follower_id', userId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(PAGE_SIZE + 1);
  if (cursor) query = query.or(postCursorFilter(cursor));
  const { data, error } = await query.overrideTypes<FollowRow[], { merge: false }>();
  if (error) throw error;

  const rows = data ?? [];
  const page = rows.slice(0, PAGE_SIZE);
  return {
    relationships: page.map((row): FollowRelationship => ({
      id: row.id,
      profileId: isFollowers ? row.follower_id : row.user_id,
      createdAt: row.created_at,
      profile: row.profile,
    })),
    next: rows.length > PAGE_SIZE && page.length ? cursorFor(page[page.length - 1]) : null,
  };
}

export function useFollowers(userId: string | undefined, direction: FollowDirection) {
  const { user } = useAuth();
  const viewerId = 'id' in user && typeof user.id === 'string' ? user.id : '';
  return useInfiniteQuery({
    queryKey: ['followers', viewerId, userId, direction],
    enabled: Boolean(userId),
    initialPageParam: null as PostCursor | null,
    queryFn: ({ pageParam }) => {
      if (!userId) throw new Error('Cannot load relationships without a user ID.');
      return fetchFollowersPage(userId, direction, pageParam);
    },
    getNextPageParam: (lastPage) => lastPage.next ?? undefined,
    staleTime: 30_000,
  });
}
