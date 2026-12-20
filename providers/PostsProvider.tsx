import { localPostsKey, useLocallyCreatedPosts } from '@/hooks/use-posts';
import { cachePostRecords, invalidatePostRecords, postRecordKey } from '@/lib/post-cache';
import { supabase } from '@/lib/supabase';
import { useQueryClient } from '@tanstack/react-query';
import React, { createContext, useContext } from 'react';
import { useAuth } from './AuthProvider';

export type Post = {
  id: string;
  user_id: string;
  parent_id?: string | null;
  text: string;
  file: string;
  created_at: string;
  tag_name?: string | null;
  debate_side?: string | null;
  repost_user_id?: string | null;
  source_comment_id?: string | null;
  locallyCreatedAt?: number;
  isDebate?: boolean | null;
  user?: User;
  repost_user?: {
    id: string;
    username: string;
    avatar?: string;
  };
  Post?: Post[]; //for replies
  likes?: { user_id: string; created_at?: string | null }[]; // added to support like state
  reposts?: { user_id: string; post_id?: string; created_at?: string | null }[];
  comments?: { id: string; parent_comment_id?: string | null; created_at?: string | null }[];
};
export type User = {
  id: string;
  username: string;
  avatar?: string;
};

export type Tag = {
  name: string;
};

export type Debate = {
  id: string;
  root_post_id: string;
  challenger_id: string;
  opponent_id: string;
  status: 'active' | 'completed';
  created_at: string;

};

interface PostsContextType {
  recentPosts: Post[];
  refetch: () => Promise<void>;
  addPost: (post: Post) => void;
  updatePost: (id: string, updates: Partial<Post>) => Promise<void>;
}

 export const PostsContext = createContext<PostsContextType | undefined>(undefined);

export const PostsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  const viewerId = 'id' in user && typeof user.id === 'string' ? user.id : '';
  const { data: recentPosts = [] } = useLocallyCreatedPosts(viewerId);
  const queryClient = useQueryClient();
 // const {uploadFile} = useUploadFile();

  // Optimistically update posts list in Query cache
  const addPost = (post: Post) => {
    const locallyCreatedPost = { ...post, locallyCreatedAt: Date.now() };
    const invalidation = invalidatePostRecords(queryClient, viewerId);
    cachePostRecords(queryClient, viewerId, [locallyCreatedPost]);
    queryClient.setQueryData<Post[]>(localPostsKey(viewerId), (old = []) =>
      [locallyCreatedPost, ...old.filter((item) => item.id !== post.id)]
    );
    void invalidation.then(() => queryClient.invalidateQueries({ queryKey: ['feed', viewerId] }))
      .catch((error) => console.error('Could not refresh post caches:', error));
  };

  const refetch = React.useCallback(async () => {
    await invalidatePostRecords(queryClient, viewerId);
    await queryClient.invalidateQueries({ queryKey: ['feed', viewerId] });
  }, [queryClient, viewerId]);

  const updatePost = async (id: string, updates: Partial<Post>) => {
    // Update Supabase
    const { error } = await supabase
      .from('Post')
      .update(updates)
      .eq('id', id);

    if (error) {
      console.error('Update post error:', error);
      return;
    }

    // Update Query cache
    const current = queryClient.getQueryData<Post>(postRecordKey(viewerId, id));
    if (current) cachePostRecords(queryClient, viewerId, [{ ...current, ...updates }]);
    queryClient.setQueryData<Post[]>(localPostsKey(viewerId), (old = []) =>
      old.map((post) => post.id === id ? { ...post, ...updates } : post)
    );
    await refetch();
  };


  return (
    <PostsContext.Provider value={{ recentPosts, refetch, addPost, updatePost }}>
      {children}
    </PostsContext.Provider>
  );
};



export const usedPosts = () => {
  const context = useContext(PostsContext);
  if (!context) throw new Error('usePosts must be used within a PostsProvider');
  return context;
};
