import { supabase } from '@/lib/supabase';
import { Post } from '@/providers/PostsProvider';
import { useQuery, useQueryClient } from '@tanstack/react-query';

export const getPosts = async (): Promise<Post[]> => {
  const { data, error } = await supabase
    .from('Post')
    //
    .select(
      '*, user:User!user_id(*),' + 'repost_user:User!repost_user_id(*),  likes:Like(*)'
      + ', reposts:Repost(user_id,post_id), comments:Comment!Comment_post_id_fkey(id,parent_comment_id)'
    )
    .is('comments.parent_comment_id', null)
    // .is('parent_id', null)
    .order('created_at', { ascending: false });

  if (error) throw error;
  return (data as unknown as Post[]) ?? [];
};



export const usePosts = () => {
  const queryClient = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery<Post[], Error>({
    queryKey: ['posts'],
    queryFn: async () => {
      const fetchedPosts = await getPosts();
      const cachedPosts = queryClient.getQueryData<Post[]>(['posts']) ?? [];
      const cachedById = new Map(cachedPosts.map((post) => [post.id, post]));

      return fetchedPosts.map((post) => {
        const cachedPost = cachedById.get(post.id);
        return cachedPost?.locallyCreatedAt === undefined
          ? post
          : { ...post, locallyCreatedAt: cachedPost.locallyCreatedAt };
      });
    },
    select: (posts) => {
      const previousPosts = queryClient.getQueryData<Post[]>(['posts']);
      if (!previousPosts?.length) return posts;

      const previousMap = new Map(previousPosts.map((post) => [post.id, post]));

      return posts.map((post) => {
        const previousPost = previousMap.get(post.id);
        if (!previousPost) return post;
        return {
          ...post,
          ...(previousPost.isDebate != null ? { isDebate: previousPost.isDebate } : {}),
          ...(previousPost.locallyCreatedAt !== undefined
            ? { locallyCreatedAt: previousPost.locallyCreatedAt }
            : {}),
        };
      });
    },
  });

  return { data, isLoading, error, refetch };
};
