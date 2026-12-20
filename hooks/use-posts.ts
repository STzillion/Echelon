import type { Post } from '@/providers/PostsProvider';
import { skipToken, useQuery } from '@tanstack/react-query';

export const localPostsKey = (viewerId: string) => ['local-posts', viewerId] as const;

export const useLocallyCreatedPosts = (viewerId: string) => useQuery<Post[]>({
  queryKey: localPostsKey(viewerId),
  queryFn: skipToken,
  initialData: [],
  staleTime: Infinity,
});
