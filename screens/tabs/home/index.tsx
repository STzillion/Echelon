// Helper to format time difference

import { Text } from '@/components/ui/text';
import type { ActivitySignal } from '@/lib/activity-ranking';
import { ActivityWeight, getActivityScore, isRecentAuthorContent } from '@/lib/activity-ranking';
import { createCompactStyleSheet } from '@/lib/compact-ui';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/providers/AuthProvider';
import { Post, usedPosts } from '@/providers/PostsProvider';
import * as Crypto from 'expo-crypto';
import * as Haptics from 'expo-haptics';
import { useFocusEffect, useIsFocused, useRouter } from 'expo-router';
import { Heart, MessageCircle, Repeat, Swords } from 'lucide-react-native';
import React from 'react';
import {
  Alert,
  FlatList,
  type FlatListProps,
  Image,
  ImageStyle,
  Platform,
  Pressable,
  RefreshControl,
  StyleProp,
  TextStyle,
  View,
  ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { PostVideo } from '../../video/postVideo';





function timeAgo(dateString: string) {
  const now = new Date();
  const date = new Date(dateString);
  const diffMs = now.getTime() - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 0 || diffSec < 600) return 'just now'; // less than 10 minutes
  if (diffSec < 60) return `${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}hr`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d`;
  const diffWeek = Math.floor(diffDay / 7);
  if (diffWeek < 4) return `${diffWeek}w`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth}mo`;
  const diffYear = Math.floor(diffDay / 365);
  return `${diffYear}y`;
}

type AvatarProfile = {
  id?: string | null;
  username?: string | null;
  avatar?: string | null;
};

function isRecentOwnRootPost(post: Post, userId: string | undefined, now: number) {
  const locallyCreatedAt = post.locallyCreatedAt;
  const createdLocallyRecently = locallyCreatedAt !== undefined
    && Number.isFinite(locallyCreatedAt)
    && isRecentAuthorContent(new Date(locallyCreatedAt).toISOString(), now);

  return post.user_id === userId
    && !post.parent_id
    && !post.repost_user_id
    && !post.source_comment_id
    && (createdLocallyRecently || isRecentAuthorContent(post.created_at, now));
}

function ProfileAvatar({
  profile,
  imageStyle,
  fallbackStyle,
  letterStyle,
}: {
  profile?: AvatarProfile | null;
  imageStyle: StyleProp<ImageStyle>;
  fallbackStyle: StyleProp<ViewStyle>;
  letterStyle: StyleProp<TextStyle>;
}) {
  const [failedUrl, setFailedUrl] = React.useState<string | null>(null);
  const avatarFile = profile?.avatar?.trim();
  const avatarUrl = profile?.id && avatarFile
    ? `${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/public/files/${profile.id}/${avatarFile}`
    : null;

  if (avatarUrl && failedUrl !== avatarUrl) {
    return (
      <Image
        source={{ uri: avatarUrl }}
        style={imageStyle}
        onError={() => setFailedUrl(avatarUrl)}
      />
    );
  }

  return (
    <View style={fallbackStyle}>
      <Text style={letterStyle}>{profile?.username?.trim()?.[0]?.toUpperCase() || '?'}</Text>
    </View>
  );
}

type FeedViewport = { x: number; y: number; width: number; height: number };
type MeasureVideo = (viewport: FeedViewport, isCurrent: () => boolean) => void;

function FeedVideo({
  uri,
  isFocused,
  isPostVisible,
  subscribe,
  measureVideos,
}: {
  uri: string;
  isFocused: boolean;
  isPostVisible: boolean;
  subscribe: (measure: MeasureVideo) => () => void;
  measureVideos: () => void;
}) {
  const viewRef = React.useRef<React.ComponentRef<typeof View>>(null);
  const [isVisible, setIsVisible] = React.useState(false);

  React.useEffect(() => subscribe((viewport, isCurrent) => {
    const view = viewRef.current;
    if (!view) return;
    view.measureInWindow((x, y, width, height) => {
      if (!isCurrent() || viewRef.current !== view) return;
      const visibleHeight = Math.min(y + height, viewport.y + viewport.height) - Math.max(y, viewport.y);
      const entirelyVisible = y >= viewport.y && y + height <= viewport.y + viewport.height;
      setIsVisible(
        width > 0 && height > 0 &&
        x < viewport.x + viewport.width && x + width > viewport.x &&
        visibleHeight > 0 && (entirelyVisible || visibleHeight >= viewport.height * 0.01)
      );
    });
  }), [subscribe]);

  return (
    <View cssInterop={false} ref={viewRef} collapsable={false} onLayout={measureVideos}>
      <PostVideo
        uri={uri}
        isVisible={isFocused && isPostVisible && isVisible}
        enforceVisibility
      />
    </View>
  );
}


export default function HomeScreen() {
  const router = useRouter();
  const isFocused = useIsFocused();
  const { user } = useAuth();
  const currentUser = user as any;
  const { posts, refetch } = usedPosts();
  const [debates, setDebates] = React.useState<any[]>([]);
  const [rootPosts, setRootPosts] = React.useState<Post[]>([]);
  const [rankedPostLikes, setRankedPostLikes] = React.useState<
    Record<string, NonNullable<Post['likes']>>
  >({});
  const [repostRows, setRepostRows] = React.useState<any[]>([]);
  const [commentContext, setCommentContext] = React.useState<{ comments: any[]; posts: Record<string, any> }>({
    comments: [],
    posts: {},
  });
  const [feedCursor, setFeedCursor] = React.useState<string | null>(null);
  const [hasMoreFeed, setHasMoreFeed] = React.useState(false);
  const [isLoadingMore, setIsLoadingMore] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);
  const loadingMoreRef = React.useRef(false);
  const [visiblePostIds, setVisiblePostIds] = React.useState<Set<string>>(new Set());
  const onViewableItemsChanged = React.useRef<NonNullable<FlatListProps<Post>['onViewableItemsChanged']>>(({ viewableItems }) => {
    setVisiblePostIds(new Set(viewableItems.map((item) => item.key)));
  }).current;
  const viewabilityConfig = React.useRef({ viewAreaCoveragePercentThreshold: 0 }).current;
  const feedExtraData = React.useMemo(() => ({ isFocused, visiblePostIds }), [isFocused, visiblePostIds]);
  const viewportRef = React.useRef<React.ComponentRef<typeof View>>(null);
  const videoMeasurements = React.useRef(new Set<MeasureVideo>());
  const measurementVersion = React.useRef(0);
  const measureVideos = React.useCallback(() => {
    const version = ++measurementVersion.current;
    const viewport = viewportRef.current;
    if (!viewport) return;
    viewport.measureInWindow((x, y, width, height) => {
      const isCurrent = () => measurementVersion.current === version && viewportRef.current === viewport;
      if (!isCurrent() || width <= 0 || height <= 0) return;
      videoMeasurements.current.forEach((measure) => measure({ x, y, width, height }, isCurrent));
    });
  }, []);
  const subscribeVideo = React.useCallback((measure: MeasureVideo) => {
    videoMeasurements.current.add(measure);
    measureVideos();
    return () => { videoMeasurements.current.delete(measure); };
  }, [measureVideos]);
  React.useEffect(() => () => { measurementVersion.current += 1; }, []);
  const pendingLikePostIds = React.useRef(new Set<string>());
  const Image_Url = `${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/public/files/`;
  


  const BUCKET = 'post-images'; 

 
  

  
  
  
 // const path = `${posts.user_id}/${post.file}`;
 // const imgUri = publicFileUrl(BUCKET, path);


 const [followingIds, setFollowingIds] = React.useState<Set<string>>(new Set());

 React.useEffect(() => {
   let cancelled = false;

   const loadFollowingIds = async () => {
     if (!currentUser?.id) {
       if (!cancelled) setFollowingIds(new Set());
       return;
     }

     const { data, error } = await supabase
       .from('Followers')
       .select('user_id')
       .eq('follower_id', currentUser.id);

     if (error) {
       console.error('Error loading followed users:', error);
       return;
     }

     if (!cancelled) {
       setFollowingIds(new Set((data ?? []).map((row) => row.user_id)));
     }
   };

   void Promise.resolve()
     .then(loadFollowingIds)
     .catch((cause) => {
       console.error('Error loading followed users:', cause);
     });
   return () => {
     cancelled = true;
   };
 }, [currentUser?.id]);

const toggleFollow = async (targetUserId: string) => {
  const isFollowing = followingIds.has(targetUserId);
  const succeeded = isFollowing
    ? await unfollowUser(targetUserId)
    : await followUser(targetUserId);

  if (!succeeded) return;

  setFollowingIds((current) => {
    const next = new Set(current);
    if (isFollowing) next.delete(targetUserId);
    else next.add(targetUserId);
    return next;
  });
};

 // Function to follow a user by inserting a record into the Followers table in Supabase
 const followUser = async (userId: string) => {
    if (!currentUser?.id) {
      console.error('Cannot follow user: sign in required.');
      return false;
    }

    const { error } = await supabase.from('Followers').insert({
      user_id: userId,
      follower_id: currentUser.id,
    });
    if (error) {
      console.error('Error following user:', error);
      return false;
    }

    await setFollowingIds((current) => new Set(current).add(userId));
    return true;
  };

  //matching follower id as established by in the database, and the user id of the person being followed, and removes the follow relationship from the database

  const unfollowUser = async (userId: string) => {
    if (!currentUser?.id) {
      console.error('Cannot unfollow user: sign in required.');
      return false;
    }

    const { error } = await supabase
      .from('Followers')
      .delete()
      .eq('user_id', userId)
      .eq('follower_id', currentUser.id);
    if (error) {
      console.error('Error unfollowing user:', error);
      return false;
    }

    await setFollowingIds((current) => {
      const next = new Set(current);
      next.delete(userId);
      return next;
    });
    return true;
  };

  

 const AddLike = async (postId: string) => {
   if (!currentUser?.id || pendingLikePostIds.current.has(postId)) return;
   const post = rootPosts.find((rootPost) => rootPost.id === postId);
   if (post?.likes?.some((like) => like.user_id === currentUser.id)) return;

   const optimisticLike = { user_id: currentUser.id, created_at: new Date().toISOString() };
   pendingLikePostIds.current.add(postId);
   Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
   setRootPosts((currentPosts) => currentPosts.map((rootPost) =>
     rootPost.id === postId
       ? { ...rootPost, likes: [...(rootPost.likes || []), optimisticLike] }
       : rootPost
   ));

   try {
     const { error } = await supabase.from('Like').insert({
       user_id: currentUser.id,
       post_id: postId,
       post_text: post?.text || '',
     });
     if (error) {
       console.error('Error adding like:', error);
       setRootPosts((currentPosts) => currentPosts.map((post) =>
         post.id === postId
           ? { ...post, likes: (post.likes || []).filter((like) =>
               like.user_id !== optimisticLike.user_id || like.created_at !== optimisticLike.created_at
             ) }
           : post
       ));
     }
   } catch (err) {
     console.error('Exception adding like:', err);
     setRootPosts((currentPosts) => currentPosts.map((post) =>
       post.id === postId
         ? { ...post, likes: (post.likes || []).filter((like) =>
             like.user_id !== optimisticLike.user_id || like.created_at !== optimisticLike.created_at
           ) }
         : post
     ));
   } finally {
     pendingLikePostIds.current.delete(postId);
   }
 }

 const RemoveLike = async (postId: string) => {
   if (!currentUser?.id || pendingLikePostIds.current.has(postId)) return;
   const removedLike = rootPosts
     .find((post) => post.id === postId)
     ?.likes?.find((like) => like.user_id === currentUser.id);
   if (!removedLike) return;

   pendingLikePostIds.current.add(postId);
   Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
   setRootPosts((currentPosts) => currentPosts.map((post) =>
     post.id === postId
       ? { ...post, likes: (post.likes || []).filter((like) => like.user_id !== currentUser.id) }
       : post
   ));

   try {
     const { error } = await supabase
       .from('Like')
       .delete()
       .eq('user_id', currentUser.id)
       .eq('post_id', postId);
     if (error) {
       console.error('Error removing like:', error);
       setRootPosts((currentPosts) => currentPosts.map((post) =>
         post.id === postId && !post.likes?.some((like) => like.user_id === currentUser.id)
           ? { ...post, likes: [...(post.likes || []), removedLike] }
           : post
       ));
     }
   } catch (err) {
     console.error('Exception removing like:', err);
     setRootPosts((currentPosts) => currentPosts.map((post) =>
       post.id === postId && !post.likes?.some((like) => like.user_id === currentUser.id)
         ? { ...post, likes: [...(post.likes || []), removedLike] }
         : post
     ));
   } finally {
     pendingLikePostIds.current.delete(postId);
   }
 }
const RemoveRepost = async (orig: Post) => {
  try {
    const rootPost = orig.parent_id
      ? posts?.find((post) => post.id === orig.parent_id) || orig
      : orig;
    const { error: repostError } = await supabase
      .from('Repost')
      .delete()
      .eq('post_id', rootPost.id)
      .eq('user_id', currentUser?.id);
    if (repostError) {
      console.error('Error removing repost:', repostError);
      return;
    }
    setRepostRows((currentRows) =>
      currentRows.filter((repost) =>
        repost.post_id !== rootPost.id || repost.user_id !== currentUser?.id
      )
    );
  } catch (err) {
    console.error('Exception removing repost:', err);
  }
};
 const addRepost = async (orig: Post) => {
  try {
    const rootPost = orig.parent_id
      ? posts?.find((post) => post.id === orig.parent_id) || orig
      : orig;
    const repostId = Crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const { error: repostError } = await supabase.from('Repost').insert({
      id: repostId,
      user_id: currentUser?.id,
      post_id: rootPost.id,
      post_text: rootPost.text,
      created_at: createdAt,
    });

    if (repostError) {
      console.error('Error creating repost record:', repostError);
      return;
    }

    setRepostRows((currentRows) => [
      {
        id: repostId,
        user_id: currentUser.id,
        post_id: rootPost.id,
        post_text: rootPost.text,
        created_at: createdAt,
        user: currentUser,
      },
      ...currentRows,
    ]);
  } catch (err) {
    console.error('Error reposting:', err);
  }
};

  const loadCommentContext = async (roots: Post[]) => {
    const sourceCommentIds = roots.map((post) => post.source_comment_id).filter(Boolean) as string[];
    if (sourceCommentIds.length === 0) {
      setCommentContext({ comments: [], posts: {} });
      return;
    }

    const { data: sources, error: sourcesError } = await supabase
      .from('Comment')
      .select('id, post_id')
      .in('id', sourceCommentIds);
    if (sourcesError) {
      console.error('Error loading reposted comments:', sourcesError);
      return;
    }

    const threadPostIds = Array.from(new Set((sources ?? []).map((comment) => comment.post_id)));
    if (threadPostIds.length === 0) return;

    const [commentsResult, postsResult] = await Promise.all([
      supabase
        .from('Comment')
        .select(
          'id, post_id, speaker_id, text, file, created_at, parent_comment_id, reply_to_comment_id, speaker:User!speaker_id(id, username, avatar), likes:Like(user_id,created_at), reposts:Repost(user_id,created_at)'
        )
        .in('post_id', threadPostIds),
      supabase.from('Post').select('id, text, user:User!user_id(id, username)').in('id', threadPostIds),
    ]);
    if (commentsResult.error || postsResult.error) {
      console.error('Error loading comment thread context:', commentsResult.error || postsResult.error);
      return;
    }

    setCommentContext({
      comments: commentsResult.data ?? [],
      posts: Object.fromEntries((postsResult.data ?? []).map((post: any) => [post.id, post])),
    });
  };

  const toggleCommentLike = async (comment: any, liked: boolean) => {
    if (!currentUser?.id) return;
    Haptics.impactAsync(liked ? Haptics.ImpactFeedbackStyle.Light : Haptics.ImpactFeedbackStyle.Medium);
    const { error } = liked
      ? await supabase.from('Like').delete().eq('user_id', currentUser.id).eq('comment_id', comment.id)
      : await supabase.from('Like').insert({
          user_id: currentUser.id,
          comment_id: comment.id,
          post_text: comment.text || '',
        });
    if (error) console.error('Error toggling comment like:', error);
    await loadFeedData(true);
  };

  const toggleCommentRepost = async (comment: any, reposted: boolean) => {
    if (!currentUser?.id) return;
    if (reposted) {
      const { error } = await supabase
        .from('Repost')
        .delete()
        .eq('user_id', currentUser.id)
        .eq('comment_id', comment.id);
      if (error) {
        console.error('Error removing comment repost:', error);
        return;
      }
      const { error: postError } = await supabase
        .from('Post')
        .delete()
        .eq('source_comment_id', comment.id)
        .eq('repost_user_id', currentUser.id);
      if (postError) console.error('Error removing comment repost post:', postError);
    } else {
      const { error } = await supabase.from('Repost').insert({
        id: Crypto.randomUUID(),
        user_id: currentUser.id,
        comment_id: comment.id,
        post_text: comment.text || '',
      });
      const repostAlreadyExists = error?.code === '23505'
        && error.message.includes('Repost_user_id_comment_id_key');
      if (error && !repostAlreadyExists) {
        console.error('Error reposting comment:', error);
        return;
      }

      const { data: existingFeedPost, error: lookupError } = await supabase
        .from('Post')
        .select('id')
        .eq('source_comment_id', comment.id)
        .eq('repost_user_id', currentUser.id)
        .limit(1)
        .maybeSingle();
      if (lookupError) {
        console.error('Error checking comment repost feed post:', lookupError);
        if (!repostAlreadyExists) {
          const { error: rollbackError } = await supabase
            .from('Repost')
            .delete()
            .eq('user_id', currentUser.id)
            .eq('comment_id', comment.id);
          if (rollbackError) console.error('Error rolling back comment repost:', rollbackError);
        }
        Alert.alert('Repost failed', 'Could not verify this comment repost in the home feed.');
        return;
      }

      if (!existingFeedPost) {
        const { error: postError } = await supabase.from('Post').insert({
          id: Crypto.randomUUID(),
          user_id: currentUser.id,
          text: comment.text,
          file: comment.file,
          repost_user_id: currentUser.id,
          source_comment_id: comment.id,
        });
        if (postError) {
          console.error('Error creating comment repost post:', postError);
          if (!repostAlreadyExists) {
            const { error: rollbackError } = await supabase
              .from('Repost')
              .delete()
              .eq('user_id', currentUser.id)
              .eq('comment_id', comment.id);
            if (rollbackError) console.error('Error rolling back comment repost:', rollbackError);
          }
          Alert.alert('Repost failed', 'Could not add this comment repost to the home feed.');
          return;
        }
      }
    }
    await loadFeedData(true);
  };

  // Walks reply targets up to the debate/post the comment was made on
  const getCommentChain = (commentId: string) => {
    const byId = new Map(commentContext.comments.map((comment) => [comment.id, comment]));
    const source = byId.get(commentId);
    if (!source) return [];

    const chain: { label: string; excerpt?: string }[] = [];
    const seen = new Set<string>([source.id]);
    let targetId = source.reply_to_comment_id ?? source.parent_comment_id;
    while (targetId && !seen.has(targetId)) {
      const target = byId.get(targetId);
      if (!target) break;
      seen.add(target.id);
      chain.push({
        label: `@${target.speaker?.username ?? 'user'}'s comment`,
        excerpt: target.text || (target.file?.endsWith('.mp4') ? 'Video' : target.file ? 'Photo' : undefined),
      });
      targetId = target.reply_to_comment_id ?? target.parent_comment_id;
    }

    const threadPost = commentContext.posts[source.post_id];
    const isDebate = debates.some((debate) => debate.root_post_id === source.post_id);
    chain.push({
      label: `@${threadPost?.user?.username ?? 'user'}'s ${isDebate ? 'debate' : 'post'}`,
      excerpt: threadPost?.text || undefined,
    });
    return chain;
  };

  const loadFeedData = async (reset = false) => {
    if (!reset && (isLoadingMore || loadingMoreRef.current)) return;
    if (!reset) loadingMoreRef.current = true;
    setIsLoadingMore(true);

    try {
    const cursor = reset ? null : feedCursor;
    let rootQuery = supabase
      .from('Post')
      .select('*, user:User!user_id(*), repost_user:User!repost_user_id(*), likes:Like(*), comments:Comment!Comment_post_id_fkey(id,parent_comment_id,created_at)')
      .is('parent_id', null)
      .is('comments.parent_comment_id', null)
      .order('created_at', { ascending: false })
      .range(0, 19);

    if (cursor) rootQuery = rootQuery.lt('created_at', cursor);

    const { data: rootData, error: rootError } = await rootQuery;

    if (rootError) {
      console.error('Error loading feed posts:', rootError);
      return;
    }

    const fetchedRoots = (rootData || []) as Post[];
    setRankedPostLikes((currentLikes) => {
      const fetchedLikes = Object.fromEntries(
        fetchedRoots.map((post) => [post.id, post.likes ?? []])
      );
      return reset ? fetchedLikes : { ...currentLikes, ...fetchedLikes };
    });
    const nextRoots = reset
      ? fetchedRoots
      : [...rootPosts, ...fetchedRoots.filter(
          (post) => !rootPosts.some((existing) => existing.id === post.id)
        )];
    setRootPosts(nextRoots);
    await loadCommentContext(nextRoots);
    setHasMoreFeed(fetchedRoots.length === 20);
    setFeedCursor(fetchedRoots[fetchedRoots.length - 1]?.created_at || feedCursor);

    if (nextRoots.length === 0) {
      setRepostRows([]);
      return;
    }

    const { data, error } = await supabase
      .from('Repost')
      .select('*, user:User!user_id(*)')
      .in('post_id', nextRoots.map((post) => post.id))
      .order('created_at', { ascending: false });
    if (error) {
      console.error('Error loading reposts:', error);
      return;
    }
    setRepostRows(data || []);
    } finally {
      if (!reset) loadingMoreRef.current = false;
      setIsLoadingMore(false);
    }
  };

 
  const loadDebates = async () => {
      try {
        const { data, error } = await supabase
          .from('Debate')
          .select('*, challenger:User!challenger_id(*), opponent:User!opponent_id(*)');
        if (error) {
          console.error('Error loading debates:', error);
          return;
        }
        setDebates(data ?? []);
      } catch (err) {
        console.error('Error loading debates:', err);
      }
    };
  const onRefresh = React.useCallback(async () => {
    setRefreshing(true);

    try {
      await refetch();
      await loadFeedData(true);
      const { data, error } = await supabase
        .from('Debate')
        .select('*, challenger:User!challenger_id(*), opponent:User!opponent_id(*)');
      if (!error && data) setDebates(data);
    } finally {
      setRefreshing(false);
    }
  }, [refetch]);

  useFocusEffect(
  React.useCallback(() => {
    loadDebates();   
    refetch();       
    loadFeedData(true);
  }, [refetch])
);

  const regex = /(#\w+)|(@\w+)|([^#@]+)/g;

  const sortedPosts = React.useMemo(() => {
    const now = Date.now();
    const postsById = new Map<string, Post>();
    rootPosts.forEach((post) => postsById.set(post.id, post));
    (posts ?? [])
      .filter((post) => isRecentOwnRootPost(post, currentUser?.id, now))
      .forEach((post) => {
        const existingPost = postsById.get(post.id);
        if (existingPost) {
          if (post.locallyCreatedAt !== undefined && existingPost.locallyCreatedAt === undefined) {
            postsById.set(post.id, { ...existingPost, locallyCreatedAt: post.locallyCreatedAt });
          }
        } else {
          postsById.set(post.id, post);
        }
      });

    return [...postsById.values()].sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  }, [rootPosts, posts, currentUser?.id]);


  const feedPosts = React.useMemo(() => {
    const rootPosts = sortedPosts.filter((post) => !post.parent_id);
    const rootPostsById = new Map(rootPosts.map((post) => [post.id, post]));
    const repostItems = repostRows
      .filter((repost) => repost.user_id !== currentUser?.id)
      .map((repost) => {
        const originalPost = rootPosts.find((post) => post.id === repost.post_id);
        if (!originalPost) return null;
        return {
          ...originalPost,
          id: `repost-${repost.id}`,
          parent_id: originalPost.id,
          repost_user_id: repost.user_id,
          repost_user: repost.user,
          created_at: repost.created_at,
        } as Post;
      })
      .filter(Boolean) as Post[];

    const now = Date.now();
    const featuredOwnPostIds = new Set(rootPosts
      .filter((post) => isRecentOwnRootPost(post, currentUser?.id, now))
      .map((post) => post.id));

    const getPostActivityScore = (post: Post) => {
      const sourcePostId = post.parent_id ?? post.id;
      const sourcePost = rootPostsById.get(sourcePostId) ?? post;
      const signals: ActivitySignal[] = [
        ...(rankedPostLikes[sourcePostId] ?? sourcePost.likes ?? []).map((like) => ({
          created_at: like.created_at,
          weight: ActivityWeight.like,
        })),
        ...(sourcePost.comments ?? []).map((comment) => ({
          created_at: comment.created_at,
          weight: ActivityWeight.reply,
        })),
        ...repostRows
          .filter((repost) => repost.post_id === sourcePostId)
          .map((repost) => ({
            created_at: repost.created_at,
            weight: ActivityWeight.repost,
          })),
      ];

      if (sourcePost.source_comment_id) {
        const sourceComment = commentContext.comments.find(
          (comment: any) => comment.id === sourcePost.source_comment_id
        );
        if (sourceComment) {
          signals.push(
            ...(sourceComment.likes ?? []).map((like: any) => ({
              created_at: like.created_at,
              weight: ActivityWeight.like,
            })),
            ...(sourceComment.reposts ?? []).map((repost: any) => ({
              created_at: repost.created_at,
              weight: ActivityWeight.repost,
            })),
            ...commentContext.comments
              .filter((comment: any) => comment.parent_comment_id === sourceComment.id)
              .map((reply: any) => ({
                created_at: reply.created_at,
                weight: ActivityWeight.reply,
              }))
          );
        }
        if (sourcePost.repost_user_id) {
          signals.push({
            created_at: sourcePost.created_at,
            weight: ActivityWeight.repost,
          });
        }
      }

      return getActivityScore(sourcePost.created_at, signals, now);
    };

    const eligiblePosts = [...rootPosts, ...repostItems]
      .filter((post) => !(post.source_comment_id && post.repost_user_id === currentUser?.id));
    const featuredOwnPosts = eligiblePosts
      .filter((post) => featuredOwnPostIds.has(post.id))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    const activityRankedPosts = eligiblePosts
      .filter((post) => !featuredOwnPostIds.has(post.id))
      .sort((a, b) => {
        const activityDifference = getPostActivityScore(b) - getPostActivityScore(a);
        if (activityDifference !== 0) return activityDifference;
        return Date.parse(b.created_at) - Date.parse(a.created_at);
      });

    return [...featuredOwnPosts, ...activityRankedPosts];
  }, [rootPosts, rankedPostLikes, repostRows, sortedPosts, commentContext, currentUser?.id]);

  React.useEffect(() => {
    if (isFocused) measureVideos();
  }, [feedPosts, isFocused, measureVideos]);



  const renderPostText = (text?: string, compact = false) => {
    if (!text) return null;
    if (Platform.OS === 'web') {
      return (
        <Text style={[styles.postText, compact ? styles.webArgumentText : styles.webPostText]}>
          {text}
        </Text>
      );
    }
    const parts = Array.from(text.matchAll(regex), (m) => m[0]);
    return (
      <Text style={styles.postText}>
        {parts.map((part, i) =>
          part.startsWith('#') ? (
            <Text key={i} style={{ fontWeight: 'bold' }}>
              {part}
            </Text>
          ) : (
            <Text key={i}>{part}</Text>
          )
        )}
      </Text>
    );
  };

  // try to show all posts
  return (
    <SafeAreaView style={[styles.container, Platform.OS === 'web' && styles.webColumn]}>
      {/* logo header */}
       <View style={[styles.header, Platform.OS === 'web' && styles.webHeader]}>
        <View style={styles.leftContainer}>
          <View style={[styles.logoCircle, Platform.OS === 'web' && styles.webLogoCircle]}>
            <Image
              source={require('@/assets/images/EchelonLogo3d.png')} 
              style={[styles.logo, Platform.OS === 'web' && styles.webLogo]}
              resizeMode="contain"
            />
          </View>
        </View>
      </View>
      {/* Feed */}
      <View cssInterop={false} ref={viewportRef} collapsable={false} style={styles.feed} onLayout={measureVideos}>
      <FlatList<Post>
        style={styles.feed}
        data={feedPosts}
        keyExtractor={(post) => post.id}
        contentContainerStyle={{ paddingBottom: Platform.OS === 'web' ? 100 : 32 }}
        showsVerticalScrollIndicator={false}
        onEndReached={() => {
          if (hasMoreFeed && !isLoadingMore) void loadFeedData(false);
        }}
        onEndReachedThreshold={2}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={viewabilityConfig}
        onScroll={measureVideos}
        onLayout={measureVideos}
        onContentSizeChange={measureVideos}
        scrollEventThrottle={100}
        windowSize={9}
        initialNumToRender={5}
        extraData={feedExtraData}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor="#22d3ee"
            colors={['#22d3ee']}
            progressBackgroundColor="#1b1b1b"
          />
        }
        ListEmptyComponent={(posts?.length ?? 0) === 0 ? (
          <Text style={{ color: 'gray', textAlign: 'center', marginTop: 24 }}>No posts yet.</Text>
        ) : undefined}
        renderItem={({ item: post, index: idx }) => {
          const originalPost = post.parent_id
            ? rootPosts.find((rootPost) => rootPost.id === post.parent_id)
            : post;
          const displayPost = originalPost || post;
          const originalPostId = originalPost?.id || post.id;
          const isLiked = originalPost?.likes?.some(
            (like: { user_id: string }) => like.user_id === currentUser?.id
          );
          const repostUserIds = new Set([
            ...repostRows
              .filter((repost) => repost.post_id === originalPostId)
              .map((repost) => repost.user_id as string),
            ...(rootPosts ?? [])
              .filter((p) => p.parent_id === originalPostId && p.repost_user_id)
              .map((p) => p.repost_user_id as string),
          ]);
          const repostCount = repostUserIds.size;
          // For reposts, check the original post's debate; otherwise check current post
          const hasExistingDebate = debates.some(d => d.root_post_id === originalPostId);
          const isSelectedAsDebate = Boolean(post.isDebate) || post.debate_side === 'root';
          const ifNotDebate = !hasExistingDebate;
          const isReposted = repostRows.some(
            (repost) => repost.post_id === originalPostId && repost.user_id === currentUser?.id
          ) || (rootPosts ?? []).some(
            p => p.parent_id === originalPostId && p.repost_user_id === currentUser?.id
          );
          const isOwnPost = Boolean(currentUser?.id && (originalPost?.user_id === currentUser.id || post.user_id === currentUser.id));
          const canDebate = isSelectedAsDebate && !isOwnPost && !hasExistingDebate;
          const isCommentRepost = Boolean(displayPost.source_comment_id);
          const sourceComment = isCommentRepost
            ? commentContext.comments.find((comment) => comment.id === displayPost.source_comment_id)
            : undefined;
          const postAuthor = isCommentRepost
            ? sourceComment?.speaker ?? displayPost.user
            : displayPost.user;
          const commentLiked = Boolean(sourceComment?.likes?.some((like: { user_id: string }) => like.user_id === currentUser?.id));
          const commentReposted = Boolean(sourceComment?.reposts?.some((repost: { user_id: string }) => repost.user_id === currentUser?.id));
          const commentReplyCount = sourceComment
            ? commentContext.comments.filter(
                (comment) => (comment.reply_to_comment_id ?? comment.parent_comment_id) === sourceComment.id
              ).length
            : 0;
          const likeActive = isCommentRepost ? commentLiked : isLiked;
          const likeTotal = isCommentRepost ? (sourceComment?.likes?.length ?? 0) : (displayPost.likes?.length ?? 0);
          const repostActive = isCommentRepost ? commentReposted : isReposted;
          const repostTotal = isCommentRepost ? (sourceComment?.reposts?.length ?? 0) : repostCount;
          const replyTotal = isCommentRepost ? commentReplyCount : (originalPost?.comments?.length ?? 0);
          const commentSpeaker = sourceComment?.speaker ?? displayPost.user;
          const commentChain = displayPost.source_comment_id ? getCommentChain(displayPost.source_comment_id) : [];
          const openPost = () => router.push({
            pathname: '/mainDebate',
            params: {
              postId: originalPostId,
              ...(displayPost.source_comment_id ? { commentId: displayPost.source_comment_id } : {}),
            },
          });
          return (
          <React.Fragment key={post.id}>
            <View style={styles.postCard}>
              <ProfileAvatar
                profile={postAuthor}
                imageStyle={styles.avatar}
                fallbackStyle={styles.grayCircleAvatar}
                letterStyle={styles.grayCircleText}
              />
              <View style={styles.postContent}>
                {/* if this post is a repost, show who reposted it */}
                
                {post.repost_user && (
                  <View style={styles.repostInfoRow}>
                    <Repeat size={15} color="#aaa" strokeWidth={2} />
                    <Text style={styles.repostInfo}>
                      Opinioned by
                    </Text>
                    <Pressable onPress = {() => router.push(
                      {pathname:`/user`, 
                      params: { userId: post.repost_user_id } 
                      })}>
                      <Text style={styles.repostInfo}>
                        {post.repost_user.username}
                      </Text>
                    </Pressable>
                  </View>
                )}
                <Pressable onPress = {() => router.push(
                  {pathname:`/user`, 
                  params: { userId: postAuthor?.id ?? displayPost.user_id }
                  })}>

                  <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 2 }}>
                    <Text style={styles.usernameNoMargin}>{postAuthor?.username || (user as any)?.username}</Text>
                    <Text style={{ fontSize: 12, color: '#888', marginLeft: 4 }}>
                      {timeAgo(displayPost.created_at)}
                    </Text>
                </View>
                </Pressable>

                <Pressable
                  onPress={openPost}
                  accessibilityRole="button"
                  accessibilityLabel={isCommentRepost ? 'Open reposted comment thread' : 'Open post comments'}
                >
                {isCommentRepost ? (
                  <View style={[styles.commentCard, Platform.OS === 'web' && styles.webCommentCard]}>
                    <View style={styles.commentCardAuthor}>
                      <ProfileAvatar
                        profile={commentSpeaker}
                        imageStyle={styles.commentCardAvatar}
                        fallbackStyle={[styles.commentCardAvatar, styles.commentCardGrayAvatar]}
                        letterStyle={styles.commentCardGrayAvatarText}
                      />
                      <Text style={[styles.username, { marginBottom: 0 }, Platform.OS === 'web' && styles.webArgumentUsername]}>
                        {commentSpeaker?.username || 'Unknown'}
                      </Text>
                      <Text style={styles.commentCardTimestamp}>
                        {timeAgo(sourceComment?.created_at || displayPost.created_at)}
                      </Text>
                    </View>

                    {commentChain.length > 0 ? (
                      <View style={styles.commentReplyContext}>
                        {commentChain.map((entry, chainIndex) => (
                          <View key={`${entry.label}-${chainIndex}`}>
                            <Text style={styles.commentReplyAttribution}>
                              {chainIndex === 0 ? 'Replying to ' : '↳ replying to '}
                              {entry.label}
                            </Text>
                            {chainIndex === 0 && entry.excerpt ? (
                              <Text
                                style={[styles.commentReplyExcerpt, Platform.OS === 'web' && styles.webCommentReplyExcerpt]}
                                numberOfLines={2}
                              >
                                {entry.excerpt}
                              </Text>
                            ) : null}
                          </View>
                        ))}
                      </View>
                    ) : null}

                    {renderPostText(sourceComment?.text ?? displayPost.text, true)}
                    {(sourceComment?.file ?? displayPost.file) ? (
                      (sourceComment?.file ?? displayPost.file).endsWith('.mp4') ? (
                        <View style={styles.commentCardMedia}>
                          <FeedVideo
                            uri={`${Image_Url}${commentSpeaker?.id ?? displayPost.user_id}/${sourceComment?.file ?? displayPost.file}`}
                            isFocused={isFocused}
                            isPostVisible={visiblePostIds.has(post.id)}
                            subscribe={subscribeVideo}
                            measureVideos={measureVideos}
                          />
                        </View>
                      ) : (
                        <Image
                          source={{ uri: `${Image_Url}${commentSpeaker?.id ?? displayPost.user_id}/${sourceComment?.file ?? displayPost.file}` }}
                          style={styles.commentCardImage}
                          resizeMode="contain"
                        />
                      )
                    ) : null}
                  </View>
                ) : null}
                
               {(ifNotDebate && !isCommentRepost) && (
                  <View>
                    {renderPostText(displayPost.text)}
                      {displayPost.file && displayPost.file.endsWith('.mp4') ? (
                                    <FeedVideo
                                      uri={`${Image_Url}${displayPost.user_id}/${displayPost.file}`}
                                      isFocused={isFocused}
                                      isPostVisible={visiblePostIds.has(post.id)}
                                      subscribe={subscribeVideo}
                                      measureVideos={measureVideos}
                                    />
                                  ) : (
                                    <Image
                                      source={{ uri: `${Image_Url}${displayPost.user_id}/${displayPost.file}` }}
                                      style={{ 
                                        width: !!displayPost.file ? '100%' : 0, 
                                        height: !!displayPost.file ? 200 : 0, 
                                        borderRadius: !!displayPost.file ? 10 : 0, 
                                        marginTop: !!displayPost.file ? 8 : 0 
                                      }}
                                    />
                                  )}
                                  
                  </View>
               )}
                {debates.filter((d) => d.root_post_id === originalPostId).map((debate) => (
                      <View key={debate.id} style={{ marginTop: 8 }}>
                        {/* ORIGINAL ARGUMENT */}
                        <View style={[styles.argumentBox, Platform.OS === 'web' && styles.webArgumentBox]}>
                          <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                            <ProfileAvatar
                              profile={originalPost?.user}
                              imageStyle={styles.avatar}
                              fallbackStyle={styles.grayCircleAvatar}
                              letterStyle={styles.grayCircleText}
                            />

                            <View style={{ flex: 1 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                                <Text style={[styles.username, Platform.OS === 'web' && styles.webArgumentUsername]}>{originalPost?.user?.username}</Text>
                                <Text style={{ fontSize: 12, color: '#888', marginLeft: 4 }}>
                                  {timeAgo(originalPost?.created_at || '')}
                                </Text>
                              </View>

                              {renderPostText(originalPost?.text, true)}

                              {originalPost?.file && originalPost.file.endsWith('.mp4') ? (
                                <FeedVideo
                                  uri={`${Image_Url}${originalPost.user_id}/${originalPost.file}`}
                                  isFocused={isFocused}
                                  isPostVisible={visiblePostIds.has(post.id)}
                                  subscribe={subscribeVideo}
                                  measureVideos={measureVideos}
                                />
                              ) : originalPost?.file ? (
                                <Image
                                  source={{ uri: `${Image_Url}${originalPost?.user_id}/${originalPost?.file}` }}
                                  style={{ 
                                    width: !!originalPost?.file ? '100%' : 0, 
                                    height: !!originalPost?.file ? (Platform.OS === 'web' ? 150 : 200) : 0, 
                                    borderRadius: !!originalPost?.file ? 10 : 0, 
                                    marginTop: !!originalPost?.file ? 8 : 0 
                                  }}
                                />
                              ) : null}
                            </View>
                          </View>
                        </View>

                        {/* VS */}
                        <Text style={styles.vsText}>
                          ──── VS ────
                        </Text>

                        {/* COUNTER ARGUMENT */}
                        <View style={[styles.argumentBox, Platform.OS === 'web' && styles.webArgumentBox]}>
                          <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                            <ProfileAvatar
                              profile={debate.challenger}
                              imageStyle={styles.avatar}
                              fallbackStyle={styles.grayCircleAvatar}
                              letterStyle={styles.grayCircleText}
                            />

                            <View style={{ flex: 1 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                                <Text style={[styles.username, Platform.OS === 'web' && styles.webArgumentUsername]}>{debate.challenger?.username}</Text>
                                <Text style={{ fontSize: 12, color: '#888', marginLeft: 4 }}>
                                  {timeAgo(debate?.created_at)}
                                </Text>
                              </View>
                              {renderPostText(debate.challenger_text, true)}
                            </View>
                          </View>
                        </View>
                      </View>
                  ))}

                </Pressable>

                  

              
               {/**/}
              <View style={styles.actionsRow}>
                  <View style={styles.likeGroup}>
                    <Pressable onPress={ () => 
                      {
                        if (isCommentRepost && sourceComment) {
                          toggleCommentLike(sourceComment, commentLiked);
                          return;
                        }
                        isLiked ? RemoveLike(originalPostId) : AddLike(originalPostId);
                      }} 
                      style={styles.actionIcon}>
                      <Heart size={19}  color={likeActive ? 'red' : 'grey'} fill={likeActive ? 'red' : 'transparent'} />
                    </Pressable>
                    {likeTotal > 0 && (
                      <Text style={styles.likeCount}>{likeTotal}</Text>
                    )}
                  </View>
                  <View style={styles.commentGroup}>
                    <Pressable
                      style={styles.actionIcon}
                      onPress={() =>
                        router.push({
                          pathname: '/mainDebate',
                          params: { postId: originalPostId },
                        })
                      }
                    >
                      <MessageCircle size={19} color="#b0b0b0" />
                    </Pressable>
                    {replyTotal > 0 && (
                      <Text style={styles.commentCount}>{replyTotal}</Text>
                    )}
                  </View>

               
                  <View style={styles.repostGroup}>
                  <Pressable
                    onPress={() => {
                      if (isCommentRepost && sourceComment) {
                        toggleCommentRepost(sourceComment, commentReposted);
                        return;
                      }
                      isReposted ? RemoveRepost(post) : addRepost(post);
                    }}
                    style={styles.actionIcon}
                  >
                    <Repeat
                      size={19}
                      color={repostActive ? 'cyan' : '#b0b0b0'}
                    />
                  </Pressable>
                  {repostTotal > 0 && (
                    <Text style={styles.repostCount}>{repostTotal}</Text>
                  )}
                </View>
                 
                  
                  
                  {canDebate && (
                    <Pressable
                      style={styles.actionIconDebateButton}
                      onPress={() =>
                        router.push({
                          pathname: '/debateScreen',
                          params: { postId: originalPostId },
                        })
                      }
                    >
                      <View style={styles.buttonContent}>
                        <Swords size={15} color="#b0b0b0" />
                        <Text style={styles.buttonText}>Debate</Text>
                      </View>
                    </Pressable>
                  )}
                </View>
              </View>
            </View>
            {idx < ((feedPosts?.length ?? 0) - 1) && (
              <View style={styles.divider} />
            )}
          </React.Fragment>
        );
        }}
      />
      </View>
    </SafeAreaView>
  );
}

const styles = createCompactStyleSheet({
  container: {
    flex: 1,
    backgroundColor: '#0f0f0f',
  },
  webColumn: {
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
    marginTop: 64,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
  },
  usernameNoMargin: {
  marginLeft: 0,
  color: 'white',
  fontWeight: '500',
  fontSize: 14.5,
},
 argumentBox: {
  backgroundColor: '#181818', // slightly different
  borderRadius: 12,
  padding: 10,
  marginTop: 8,

  borderWidth: 0.5,
  borderColor: '#343232', // 
},
 webArgumentBox: {
  padding: 5,
  marginTop: 3,
  borderRadius: 18,
  overflow: 'hidden',
  minHeight: 0,
  height: 'auto',
 },
 webArgumentUsername: {
  fontSize: 13,
 },
 webArgumentText: {
  fontSize: 12.5,
  lineHeight: 1.36,
  marginBottom: 2,
 },
 vsText: {
   color: '#888',
   textAlign: 'center',
   marginVertical: 6,
   fontSize: 12,
 },

  actionIcon: {
    padding: 4,
  },

  actionIconDebateButton: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1a1a1a', // Dark background
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20, // Rounded pill shape
    borderWidth: 1,
    borderColor: '#333', // Subtle border
  },
  buttonContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6, // Space between icon and text
  },
  buttonText: {
    color: '#b0b0b0',
    fontSize: 11,
    fontWeight: '700',
  },
  header: {
     flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#181818',
    paddingHorizontal: 156,
    paddingVertical: 26,
    borderBottomWidth: 1,
    borderBottomColor: '#333',
  },
  webHeader: {
    paddingHorizontal: 12,
    paddingVertical: 14,
  },
  webLogoCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
  },
  webLogo: {
    width: 70,
    height: 70,
  },
    logo: {
    width: 100,
    height: 100,
    marginRight: 1,
    
  },
  feed: {
    flex: 1,
    paddingHorizontal: 0,
    paddingTop: 0,
  },
  postCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: '#0f0f0f',
    borderRadius: 18,
    marginHorizontal: 10,
    marginTop: 10,
    padding: 10,
    shadowColor: '#000',
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 1,
  },
  avatar: {
    width: 35,
    height: 35,
    borderRadius: 20,
    backgroundColor: '#444',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
    marginTop: 2,
  },
  postContent: {
    flex: 1,
    flexDirection: 'column',
  },
  username: {
    color: 'white',
    fontWeight: '500',
    fontSize: 14.5,
    marginBottom: 2,
  },
  postText: {
    color: '#fff',
    fontSize: 14.5,
    lineHeight: 22,          // increased line height for better spacing
    marginBottom: 5,
  },
  webPostText: {
    color: '#fff',
    fontSize: 12.5,
    lineHeight: 1.36,
    marginBottom: 2,
  },
  likeCount: {
    color: '#b0b0b0',
    fontSize: 13,
    fontWeight: '600', // make number stand out
    marginLeft: 1, // even closer to heart
  },
  likeGroup: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  commentGroup: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  commentCount: {
    color: '#b0b0b0',
    fontSize: 13,
    fontWeight: '600',
    marginLeft: 1,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 4,
    gap: 36,
  },

  divider: {
    height: 1,
    backgroundColor: '#222',
    marginTop: 8,
    width: '100%',
    alignSelf: 'center',
  },
  grayCircleAvatar: {
    width: 35,
    height: 35,
    borderRadius: 20,
    backgroundColor: '#444',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
    marginTop: 2,
  },
  grayCircleText: {
    color: '#fff',
    fontWeight: '400',
    fontSize: 14.5,
  },
    leftContainer: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  
  logoCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#181818',
    justifyContent: 'center',
    alignItems: 'center',
    alignSelf: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.10,
    shadowRadius: 8,
    elevation: 2,
  },
  repostInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 5,
    marginLeft: 4,
  },
  commentCard: {
    backgroundColor: '#181818',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.12)',
    padding: 9,
    marginTop: 4,
  },
  webCommentCard: {
    padding: 6,
    borderRadius: 8,
  },
  commentCardAuthor: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 3,
  },
  commentCardAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
  },
  commentCardGrayAvatar: {
    backgroundColor: '#444',
    alignItems: 'center',
    justifyContent: 'center',
  },
  commentCardGrayAvatarText: {
    color: 'white',
    fontSize: 12,
    fontWeight: '600',
  },
  commentCardTimestamp: {
    color: '#888888',
    fontSize: 11,
  },
  commentReplyAttribution: {
    color: '#22d3ee',
    fontSize: 11,
    fontWeight: '600',
  },
  commentReplyContext: {
    borderLeftWidth: 2,
    borderLeftColor: 'rgba(34, 211, 238, 0.6)',
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    paddingLeft: 8,
    paddingVertical: 5,
    paddingRight: 6,
    marginBottom: 7,
  },
  commentReplyExcerpt: {
    color: '#9ca3af',
    fontSize: 12,
    lineHeight: 16,
    marginTop: 2,
  },
  webCommentReplyExcerpt: {
    fontSize: 12.5,
    lineHeight: 1.35,
  },
  commentCardMedia: {
    width: '100%',
    borderRadius: 10,
    overflow: 'hidden',
    marginBottom: 4,
  },
  commentCardImage: {
    width: '100%',
    height: 80,
    borderRadius: 10,
    marginBottom: 4,
  },
  repostInfo: {
    color: '#aaa',
    fontSize: 14,
    marginLeft: 4,
    marginRight: 4,
  },
  repostGroup: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  repostCount: {
    color: '#aaa',
    fontSize: 13,
    fontWeight: '600',
    marginLeft: 1,
  },
  ongoingDebateBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(34, 211, 238, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(34, 211, 238, 0.25)',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginTop: 10,
    marginBottom: 4,
  },
  ongoingDebateLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  ongoingDebatePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(34, 211, 238, 0.18)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  ongoingDebateBadgeText: {
    color: '#22d3ee',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  ongoingDebateSubtitle: {
    color: '#9ca3af',
    fontSize: 12,
    fontWeight: '500',
    maxWidth: '50%',
  },
  ongoingDebateViewPrompt: {
    color: '#22d3ee',
    fontSize: 12,
    fontWeight: '700',
  },
  debatePanel: {
    marginTop: 8,
    marginBottom: 2,
    backgroundColor: '#1b1b2a',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#394156',
    padding: 8,
  },
  debateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  debateUser: {
    color: '#d6e4ff',
    fontWeight: '700',
    fontSize: 12,
  },
  debateVs: {
    color: '#202124',
    fontWeight: '800',
    marginHorizontal: 4,
  },
  debateStatus: {
    marginTop: 4,
    color: '#272829',
    fontSize: 11,
    textAlign: 'center',
  },

});
