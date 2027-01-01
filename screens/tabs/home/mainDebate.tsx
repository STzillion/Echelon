import { Text } from '@/components/ui/text';
import { collapseDebatesForComments, CommentDebateList } from '@/components/shared/comment-debate-list';
import { CommentItem, useComments } from '@/hooks/use-comments';
import {
  InlineCommentDebate,
  useCommentDebates,
  useDebate,
} from '@/hooks/use-debate';
import { findOffscreenThreads, groupCommentsByThread } from '@/lib/comment-threads';
import { createCompactStyleSheet } from '@/lib/compact-ui';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/providers/AuthProvider';
import { Post, User } from '@/providers/PostsProvider';
import { useUploadFile } from '@/providers/uploadfile';
import { PostVideo } from '@/screens/video/postVideo';
import { BlurView } from 'expo-blur';
import * as Crypto from 'expo-crypto';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import { LinearGradient } from 'expo-linear-gradient';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Heart,
  Image as ImageIcon,
  MessageCircle,
  Repeat,
  Send,
  Swords,
  Video as VideoIcon,
  X
} from 'lucide-react-native';
import React, { ComponentRef, Fragment, ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Easing,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  LayoutChangeEvent,
  Modal,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const MAIN_DEBATE_SIZE_SCALE = 1.05;
const COMMENT_CARD_WIDTH_PERCENT = 90;
const INLINE_DEBATE_CARD_WIDTH_PERCENT = 79;
const INLINE_DEBATE_CARD_MARGIN_PERCENT = 4;
const MAIN_DEBATE_UNSCALED_INDICATORS = new Set([
  'dot',
  'dotActive',
  'dotsIndicatorContainer',
  'paginationRow',
  'debateThreadDot',
  'debateThreadDotActive',
  'threadDot',
  'threadDotActive',
  'commentThreadDots',
  'threadPagination',
]);
const scaleMainDebateUiSize = (size: number) => size * MAIN_DEBATE_SIZE_SCALE;

interface ExchangeItem {
  id: string;
  speakerId: string;
  speakerName: string;
  speakerHandle: string;
  avatar?: string | null;
  text: string;
  file?: string | null;
  createdAt: string;
  side: 'root' | 'challenger';
  roundNumber: number;
}

function timeAgo(dateString: string) {
  const now = new Date();
  const date = new Date(dateString);
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (diffSec < 600) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}hr`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d`;
  return `${Math.floor(diffDay / 7)}w`;
}

// Remembered so a remounted thread keeps its height instead of resizing as images reload.
const mediaAspectRatios = new Map<string, number>();

function RoundedMediaImage({ uri, maxHeight }: { uri: string; maxHeight: number }) {
  const [containerWidth, setContainerWidth] = useState(0);
  const [aspectRatio, setAspectRatio] = useState<number | null>(() => mediaAspectRatios.get(uri) ?? null);
  const responsiveMaxHeight = Platform.OS === 'web' && containerWidth > 0
    ? Math.max(maxHeight, Math.min(420, containerWidth * 0.75))
    : maxHeight;
  const imageWidth = aspectRatio && containerWidth > 0
    ? Math.min(containerWidth, responsiveMaxHeight * aspectRatio)
    : containerWidth;
  const imageHeight = aspectRatio && imageWidth > 0 ? imageWidth / aspectRatio : responsiveMaxHeight;

  return (
    <View
      onLayout={({ nativeEvent }) => setContainerWidth(nativeEvent.layout.width)}
      style={{
        width: '100%',
        height: aspectRatio ? imageHeight : responsiveMaxHeight,
        marginTop: 8,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 10,
        overflow: 'hidden',
      }}
    >
      <Image
        source={{ uri }}
        onLoad={({ nativeEvent }) => {
          const source = nativeEvent?.source;
          if (source?.width > 0 && source?.height > 0) {
            mediaAspectRatios.set(uri, source.width / source.height);
            setAspectRatio(source.width / source.height);
          }
        }}
        style={{
          width: imageWidth > 0 ? imageWidth : '100%',
          height: imageHeight,
          borderRadius: 10,
        }}
        resizeMode="contain"
      />
    </View>
  );
}

function createCommentMediaFilename(extension: 'jpg' | 'mp4') {
  return `${Date.now()}-comment.${extension}`;
}

const loadingSlideId = (threadRootId: string) => `${threadRootId}-loading-replies`;

type ThreadScrollRequest = {
  token: number;
  index?: number;
  offset?: number;
};

type DebateThreadComment = CommentItem & {
  round_number: number;
};

type DebateReference = {
  comment: CommentItem;
  onPress: () => void;
  accessibilityLabel: string;
};

function CommentDebateSection({
  targetComment,
  width,
  comments,
  connectorX,
  connectToNext,
  onPressRootComment,
  renderComment,
}: {
  targetComment: CommentItem;
  width: number;
  comments: DebateThreadComment[];
  connectorX: number;
  connectToNext: boolean;
  onPressRootComment: (commentId: string) => void;
  renderComment: (
    comment: DebateThreadComment,
    reference: DebateReference,
    isActive: boolean,
    onCardLayout: (event: LayoutChangeEvent) => void,
    onAuthorLayout: (event: LayoutChangeEvent) => void,
  ) => ReactNode;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [commentHeights, setCommentHeights] = useState<Record<string, number>>({});
  const [authorHeights, setAuthorHeights] = useState<Record<string, number>>({});
  const [scrollRequest, setScrollRequest] = useState<ThreadScrollRequest>();
  const carouselWidth = Math.max(width, 1);
  const webWindowStart = Math.max(0, activeIndex - 1);
  const webWindowEnd = Math.min(comments.length, activeIndex + 2);
  const activeComment = comments[activeIndex];
  const cardLeft = carouselWidth *
    (100 - INLINE_DEBATE_CARD_WIDTH_PERCENT - INLINE_DEBATE_CARD_MARGIN_PERCENT) / 100;
  const connectorBranchLeft = activeIndex > 0 ? 0 : Math.min(connectorX, cardLeft);
  const avatarCenterY = styles.inlineDebateCard.padding + styles.debateCard.borderWidth +
    (activeComment ? authorHeights[activeComment.id] ?? styles.threadAvatar.height : 0) / 2;

  const goToPage = (index: number) => {
    const boundedIndex = Math.max(0, Math.min(index, comments.length - 1));
    setActiveIndex(boundedIndex);
    setScrollRequest((current) => ({
      token: (current?.token ?? 0) + 1,
      offset: boundedIndex * carouselWidth,
    }));
  };

  const handleMomentumScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const index = Math.round(event.nativeEvent.contentOffset.x / carouselWidth);
    setActiveIndex(Math.max(0, Math.min(index, comments.length - 1)));
  };

  const renderCommentAtIndex = (index: number) => {
    const comment = comments[index];
    return renderComment(
      comment,
      {
        comment: targetComment,
        onPress: () => {
          if (index === 0) {
            onPressRootComment(targetComment.id);
          } else {
            goToPage(index - 1);
          }
        },
        accessibilityLabel: index === 0
          ? `Go to debated comment by ${targetComment.speaker?.username || 'user'}`
          : `Go to previous debate response by ${comments[index - 1].speaker?.username || 'user'}`,
      },
      activeIndex === index,
      (event) => {
        const height = event.nativeEvent.layout.height;
        if (height <= 0) return;
        setCommentHeights((current) =>
          current[comment.id] === height ? current : { ...current, [comment.id]: height }
        );
      },
      (event) => {
        const height = event.nativeEvent.layout.height;
        if (height <= 0) return;
        setAuthorHeights((current) =>
          current[comment.id] === height ? current : { ...current, [comment.id]: height }
        );
      }
    );
  };

  return (
    <View style={styles.commentDebateSection}>
      {activeComment || connectToNext ? (
        <View
          pointerEvents="none"
          style={[
            styles.debateConnector,
            {
              left: connectorX - styles.debateConnector.width / 2,
              bottom: connectToNext ? 0 : undefined,
              height: connectToNext ? undefined : avatarCenterY,
            },
          ]}
        />
      ) : null}
      {activeComment ? (
        <View
          pointerEvents="none"
          style={[
            styles.debateConnectorBranch,
            activeIndex > 0 && styles.debateReplyConnectorBranch,
            {
              top: avatarCenterY - styles.debateConnectorBranch.height / 2,
              left: connectorBranchLeft,
              width: Math.max(connectorX, cardLeft) - connectorBranchLeft + styles.debateConnector.width / 2,
            },
          ]}
        />
      ) : null}
      <View style={styles.commentCarouselViewport}>
        <CommentThreadScroller
          width={carouselWidth}
          height={comments[activeIndex] ? commentHeights[comments[activeIndex].id] : undefined}
          items={comments}
          slideCount={comments.length}
          request={scrollRequest}
          onLayout={() => {}}
          renderItem={(_item, index) => renderCommentAtIndex(index)}
          onScrollPositionChange={(offset) => {
            const index = Math.max(0, Math.min(Math.round(offset / carouselWidth), comments.length - 1));
            setActiveIndex(index);
          }}
          onMomentumScrollEnd={handleMomentumScrollEnd}
        >
          {webWindowStart > 0 ? <View style={{ width: webWindowStart * carouselWidth }} /> : null}
          {comments.slice(webWindowStart, webWindowEnd).map((comment, index) => (
            <Fragment key={comment.id}>
              {renderCommentAtIndex(webWindowStart + index)}
            </Fragment>
          ))}
        </CommentThreadScroller>
        {Platform.OS === 'web' && comments.length > 1 ? (
          <View pointerEvents="box-none" style={styles.webCarouselArrows}>
            <Pressable
              onPress={() => goToPage(activeIndex - 1)}
              disabled={activeIndex <= 0}
              accessibilityRole="button"
              accessibilityLabel="Previous debate comment"
              style={[styles.webCarouselArrow, styles.webCarouselArrowLeft, activeIndex <= 0 && styles.webCarouselArrowDisabled]}
            >
              <ChevronLeft size={scaleMainDebateUiSize(17)} color="#fff" />
            </Pressable>
            <Pressable
              onPress={() => goToPage(activeIndex + 1)}
              disabled={activeIndex >= comments.length - 1}
              accessibilityRole="button"
              accessibilityLabel="Next debate comment"
              style={[styles.webCarouselArrow, styles.webCarouselArrowRight, activeIndex >= comments.length - 1 && styles.webCarouselArrowDisabled]}
            >
              <ChevronRight size={scaleMainDebateUiSize(17)} color="#fff" />
            </Pressable>
          </View>
        ) : null}
      </View>
      <View style={[styles.threadPagination, styles.inlineDebatePagination]}>
        {comments.map((comment, index) => (
          <View
            key={comment.id}
            style={[styles.debateThreadDot, index === activeIndex && styles.debateThreadDotActive]}
          />
        ))}
      </View>
    </View>
  );
}

type FlatListScrollViewBridgeProps = React.ComponentProps<typeof ScrollView> & {
  ref?: React.Ref<ComponentRef<typeof ScrollView>>;
};

function FlatListScrollViewBridge({
  ref,
  ...props
}: FlatListScrollViewBridgeProps) {
  return <ScrollView {...props} scrollViewRef={ref} />;
}

function CommentThreadScroller<T extends { id: string }>({
  width,
  height,
  items,
  slideCount,
  request,
  onLayout,
  renderItem,
  extraData,
  onUserScrollBegin,
  onScrollPositionChange,
  onMomentumScrollEnd,
  children,
}: {
  width: number;
  height?: number;
  items: T[];
  slideCount: number;
  request?: ThreadScrollRequest;
  onLayout: (event: LayoutChangeEvent) => void;
  renderItem: (item: T, index: number) => ReactNode;
  extraData?: unknown;
  onUserScrollBegin?: () => void;
  onScrollPositionChange?: (offset: number) => void;
  onMomentumScrollEnd: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  children: ReactNode;
}) {
  const [translateX] = useState(() => new Animated.Value(0));
  const listRef = useRef<FlatList<T>>(null);
  const appliedRequestToken = useRef<number | null>(null);
  const [nativeLayout, setNativeLayout] = useState<{ width: number; height: number } | null>(null);
  const [nativeContentSize, setNativeContentSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'web' || request?.offset === undefined || !width) return;
    const nextIndex = Math.max(0, Math.min(Math.round(request.offset / width), slideCount - 1));
    Animated.timing(translateX, {
      toValue: -nextIndex * width,
      duration: 280,
      useNativeDriver: false,
    }).start();
  }, [request?.token, request?.offset, slideCount, translateX, width]);

  useLayoutEffect(() => {
    if (Platform.OS === 'web' || request?.offset === undefined) return;
    if (!width || !nativeLayout || !nativeContentSize) return;
    if (appliedRequestToken.current === request.token || !listRef.current) return;
    if (nativeContentSize.width + 1 < request.offset + width) return;
    appliedRequestToken.current = request.token;
    listRef.current.scrollToOffset({ offset: request.offset, animated: false });
  }, [
    nativeContentSize,
    nativeLayout,
    request?.token,
    request?.offset,
    width,
  ]);

  if (Platform.OS === 'web') {
    return (
      <View style={{ width, height, overflow: 'hidden' }} onLayout={onLayout}>
        <Animated.View style={{ flexDirection: 'row', alignItems: 'flex-start', transform: [{ translateX }] }}>
          {children}
        </Animated.View>
      </View>
    );
  }

  const handleNativeScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    onScrollPositionChange?.(event.nativeEvent.contentOffset.x);
  };

  const handleNativeLayout = (event: LayoutChangeEvent) => {
    const { width: layoutWidth, height: layoutHeight } = event.nativeEvent.layout;
    setNativeLayout((current) =>
      current?.width === layoutWidth && current.height === layoutHeight
        ? current
        : { width: layoutWidth, height: layoutHeight }
    );
    onLayout(event);
  };

  const handleNativeContentSizeChange = (contentWidth: number, contentHeight: number) => {
    setNativeContentSize((current) =>
      current?.width === contentWidth && current.height === contentHeight
        ? current
        : { width: contentWidth, height: contentHeight }
    );
  };

  return (
    <FlatList
      ref={listRef}
      style={height === undefined ? undefined : { height }}
      contentContainerStyle={{ alignItems: 'flex-start' }}
      data={items}
      extraData={extraData}
      renderItem={({ item, index }) => (
        <View style={{ width }}>
          {renderItem(item, index)}
        </View>
      )}
      keyExtractor={(item) => item.id}
      horizontal
      pagingEnabled
      showsHorizontalScrollIndicator={false}
      decelerationRate="fast"
      snapToInterval={width}
      snapToAlignment="start"
      nestedScrollEnabled
      onLayout={handleNativeLayout}
      onScrollBeginDrag={() => {
        if (request) appliedRequestToken.current = request.token;
        onUserScrollBegin?.();
      }}
      onScroll={handleNativeScroll}
      scrollEventThrottle={16}
      onContentSizeChange={handleNativeContentSizeChange}
      onMomentumScrollEnd={onMomentumScrollEnd}
      initialNumToRender={2}
      maxToRenderPerBatch={3}
      updateCellsBatchingPeriod={16}
      windowSize={5}
      getItemLayout={(_, index) => ({ length: width, offset: width * index, index })}
      renderScrollComponent={(props) => <FlatListScrollViewBridge {...props} />}
    />
  );
}

export default function MainDebateScreen() {
  const { postId, debateId, commentId } = useLocalSearchParams<{
    postId?: string;
    debateId?: string;
    commentId?: string;
  }>();
  const router = useRouter();
  const { user } = useAuth();
  const currentUser = user as any;
  const { uploadFile } = useUploadFile();
  const { width: windowWidth } = useWindowDimensions();
  const screenWidth = Platform.OS === 'web' ? Math.min(windowWidth, 500) : windowWidth;

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [rootPost, setRootPost] = useState<Post | null>(null);
  const [acknowledgedCommentJumpId, setAcknowledgedCommentJumpId] = useState<string | null>(null);
  const [failedCommentJumpId, setFailedCommentJumpId] = useState<string | null>(null);
  const [feedCommentFocus, setFeedCommentFocus] = useState<{
    commentId: string;
    threadRootId: string;
  } | null>(null);
  const [commentHighlightOpacity] = useState(() => new Animated.Value(0));
  const commentDimOpacity = React.useMemo(() => commentHighlightOpacity.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 0.4],
  }), [commentHighlightOpacity]);
  const [collapsedCommentDebates, setCollapsedCommentDebates] = useState<Record<string, boolean>>({});
  const [exchanges, setExchanges] = useState<ExchangeItem[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [hideExchangesBanner, setHideExchangesBanner] = useState(false);
  const [repostCount, setRepostCount] = useState(0);
  const [isReposted, setIsReposted] = useState(false);
  const [commentCount, setCommentCount] = useState(0);
  const {
    data: comments,
    commentCount: commentsCount,
    isLoadingMoreTopLevel,
    hasMoreTopLevel,
    threadErrors,
    replyCounts,
    unloadedReplies,
    isThreadLoading,
    threadHasMore,
    loadMoreTopLevel,
    loadMoreThreadReplies,
    loadCommentPath,
    addComment,
    updateComment,
    refetch: refetchComments,
  } = useComments(rootPost?.id, currentUser?.id);
  const threadsById = React.useMemo(() => groupCommentsByThread(comments ?? []), [comments]);

  const getThreadComments = useCallback(
    (threadRootId: string) => threadsById.get(threadRootId) ?? [],
    [threadsById]
  );

  // Loaded comments, plus one spinner slide while the thread has replies still to fetch.
  const getThreadSlides = useCallback(
    (threadRootId: string): { id: string }[] => {
      const threadComments = getThreadComments(threadRootId);
      return unloadedReplies[threadRootId]
        ? [...threadComments, { id: loadingSlideId(threadRootId) }]
        : threadComments;
    },
    [getThreadComments, unloadedReplies]
  );
  // Already in thread-score order: see the ranked_comment_threads database function.
  const rankedTopLevelComments = React.useMemo(
    () => (comments ?? []).filter((comment) => !comment.parent_comment_id),
    [comments]
  );
  const {
    commentDebates,
    load: loadCommentDebates,
    loadSegments: loadDebateSegments,
    refresh: refreshCommentDebates,
    create: createInlineCommentDebate,
    submitResponse: submitInlineCommentDebateResponse,
  } = useCommentDebates();
  const {
    debate,
    targetComment: debateTargetComment,
    segments: activeDebateSegments,
    load: loadDebate,
    submitSegment,
  } = useDebate();

  // Votes state
  const [opVotes, setOpVotes] = useState(31);
  const [challengerVotes, setChallengerVotes] = useState(44);
  const [userVote, setUserVote] = useState<'op' | 'challenger' | null>(null);

  // Reply Composer State
  const [replyText, setReplyText] = useState('');
  const [isSubmittingReply, setIsSubmittingReply] = useState(false);
  const [replyPhoto, setReplyPhoto] = useState<string>('');
  const [replyVideo, setReplyVideo] = useState<string>('');
  const [isUploadingMedia, setIsUploadingMedia] = useState(false);

  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const mainScrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

  const loadDebateData = async (showLoader = true) => {
    try {
      if (showLoader) setLoading(true);
      const targetPostId = postId;

      // 1. Fetch root post
      let postData: any = null;
      if (targetPostId) {
        const { data, error } = await supabase
          .from('Post')
          .select('*, user:User!user_id(*), likes:Like(*)')
          .eq('id', targetPostId)
          .maybeSingle();

        if (error) console.warn('Error loading root post:', error.message);
        postData = data;

        if (data?.parent_id && data?.repost_user_id) {
          const { data: originalPost } = await supabase
            .from('Post')
            .select('*, user:User!user_id(*), likes:Like(*)')
            .eq('id', data.parent_id)
            .maybeSingle();
          if (originalPost) postData = originalPost;
        }

        // A reposted comment opens the debate/post the comment was made on
        if (data?.source_comment_id) {
          const { data: sourceComment } = await supabase
            .from('Comment')
            .select('post_id')
            .eq('id', data.source_comment_id)
            .maybeSingle();
          if (sourceComment?.post_id) {
            const { data: sourcePost } = await supabase
              .from('Post')
              .select('*, user:User!user_id(*), likes:Like(*)')
              .eq('id', sourceComment.post_id)
              .maybeSingle();
            if (sourcePost) postData = sourcePost;
          }
        }

        setRootPost(postData as any);
      }

      const loadRelatedPostData = (rootId: string) => Promise.all([
        supabase
          .from('Post')
          .select('*, user:User!user_id(*)')
          .eq('parent_id', rootId)
          .is('repost_user_id', null)
          .order('created_at', { ascending: true }),
        Promise.all([
          supabase
            .from('Post')
            .select('repost_user_id')
            .eq('parent_id', rootId)
            .not('repost_user_id', 'is', null),
          supabase
            .from('Repost')
            .select('user_id')
            .eq('post_id', rootId),
        ]),
      ]);

      // The post's related data does not depend on loading the debate.
      const [debateOutcome, relatedOutcome] = await Promise.allSettled([
        loadDebate(postData?.id || targetPostId, debateId),
        postData?.id ? loadRelatedPostData(postData.id) : Promise.resolve(null),
      ]);
      if (debateOutcome.status === 'rejected') throw debateOutcome.reason;
      if (relatedOutcome.status === 'rejected') throw relatedOutcome.reason;
      const debateResult = debateOutcome.value;
      const preloadedRelatedData = relatedOutcome.value;
      const debateData = debateResult.debate;
      const targetComment = debateResult.targetComment as unknown as CommentItem | null;
      const debateSegments = debateResult.segments;

      if (!postData && targetComment?.post_id) {
        const { data: targetPost, error: targetPostError } = await supabase
          .from('Post')
          .select('*, user:User!user_id(*), likes:Like(*)')
          .eq('id', targetComment.post_id)
          .maybeSingle();

        if (targetPostError) {
          console.error('Error loading post for comment-rooted debate:', targetPostError);
        } else if (targetPost) {
          postData = targetPost;
          setRootPost(targetPost as Post);
        }
      }

      // Comment-rooted debates may need to resolve the post before loading related data.
      const currentRootId = postData?.id || debateData?.root_post_id;
      let threadPosts: any[] = [];
      if (currentRootId) {
        const [{ data: repliesData }, [{ data: postReposts }, { data: legacyReposts }]] =
          preloadedRelatedData ?? await loadRelatedPostData(currentRootId);

        threadPosts = (repliesData || []).filter((p) => !p.repost_user_id);
        setCommentCount(threadPosts.filter((p) => !p.debate_side).length);

        const repostUserIds = new Set([
          ...(postReposts || []).map((repost) => repost.repost_user_id),
          ...(legacyReposts || []).map((repost) => repost.user_id),
        ]);
        setRepostCount(repostUserIds.size);

        if (currentUser?.id) {
          setIsReposted(repostUserIds.has(currentUser.id));
        }
      }

      // 4. Construct exchanges list
      const items: ExchangeItem[] = [];

      // Exchange 0: Root opinion
      if (postData && !debateData?.root_comment_id) {
        items.push({
          id: postData.id,
          speakerId: postData.user_id,
          speakerName: postData.user?.username || 'Original Poster',
          speakerHandle: postData.user?.username?.toLowerCase() || 'op',
          avatar: postData.user?.avatar,
          text: postData.text || '',
          file: postData.file,
          createdAt: postData.created_at,
          side: 'root',
          roundNumber: 1,
        });
      }

      if (debateSegments.length > 0) {
        debateSegments.forEach((segment) => {
          const speaker =
            segment.speaker_id === debateData?.challenger_id
              ? debateData.challenger
              : segment.speaker_id === debateData?.opponent_id
                ? debateData.opponent
                : segment.speaker_id === postData?.user_id
                  ? postData.user
                  : null;
          items.push({
            id: segment.id,
            speakerId: segment.speaker_id,
            speakerName: speaker?.username || 'Debater',
            speakerHandle: speaker?.username?.toLowerCase() || 'debater',
            avatar: speaker?.avatar,
            text: segment.text || '',
            file: segment.file,
            createdAt: segment.created_at,
            side: segment.side === 'root' ? 'root' : 'challenger',
            roundNumber: segment.round_number,
          });
        });
      } else {
        // Legacy debates created before DebateSegment existed.
        if (debateData && debateData.challenger_text) {
          items.push({
            id: `${debateData.id}-challenger`,
            speakerId: debateData.challenger_id,
            speakerName: debateData.challenger?.username || 'Challenger',
            speakerHandle: debateData.challenger?.username?.toLowerCase() || 'challenger',
            avatar: debateData.challenger?.avatar ?? undefined,
            text: debateData.challenger_text || '',
            file: debateData.challenger_file || null,
            createdAt: debateData.created_at || '',
            side: 'challenger',
            roundNumber: 2,
          });
        }

        threadPosts.forEach((tp) => {
          const isOp = tp.user_id === postData?.user_id;
          items.push({
            id: tp.id,
            speakerId: tp.user_id,
            speakerName: tp.user?.username || (isOp ? 'Original Poster' : 'Challenger'),
            speakerHandle: tp.user?.username?.toLowerCase() || 'user',
            avatar: tp.user?.avatar,
            text: tp.text || '',
            file: tp.file,
            createdAt: tp.created_at,
            side: isOp ? 'root' : 'challenger',
            roundNumber: items.length + 1,
          });
        });
      }

      setExchanges(items);

      // Initial vote counts based on debate or defaults
      const baseOp = 31 + (postData?.likes?.length || 0);
      const baseChallenger = 44;
      setOpVotes(baseOp);
      setChallengerVotes(baseChallenger);
    } catch (err) {
      console.error('Error fetching debate screen data:', err);
    } finally {
      if (showLoader) setLoading(false);
    }
  };

  const handleRefresh = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setRefreshing(true);
    try {
      await loadDebateData(false);
      await refetchComments();
      await refreshCommentDebates();
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void Promise.resolve().then(() => loadDebateData());
  }, [postId, debateId]);

  const opUserSource = debate?.root_comment_id
    ? debate?.opponent || debateTargetComment?.speaker
    : rootPost?.user;
  const opUser: User = {
    id: opUserSource?.id || debate?.opponent_id || rootPost?.user_id || '',
    username: opUserSource?.username || 'Original Poster',
    avatar: opUserSource?.avatar ?? undefined,
  };

  const challengerUser: User = {
    id: debate?.challenger?.id || debate?.challenger_id || '',
    username: debate?.challenger?.username || 'Challenger',
    avatar: debate?.challenger?.avatar ?? undefined,
  };

  const lastExchange = exchanges.length > 0 ? exchanges[exchanges.length - 1] : null;
  const isLastSpeakerChallenger = lastExchange ? lastExchange.side === 'challenger' : true;

  // Next speaker is OP if last was challenger otherwise next is Challenger
  const nextSpeakerId = isLastSpeakerChallenger ? opUser.id : challengerUser.id;
  const nextSpeakerName = isLastSpeakerChallenger ? opUser.username : challengerUser.username;
  const isCurrentUserDebater = Boolean(
    currentUser?.id && (currentUser.id === opUser.id || currentUser.id === challengerUser.id)
  );
  const isCurrentUserTurn = Boolean(
    currentUser?.id && isCurrentUserDebater && currentUser.id === nextSpeakerId
  );

  // Total slides = all exchanges + (1 final slide if it is currently the logged-in user's turn)
  const totalSlides = exchanges.length + (isCurrentUserTurn ? 1 : 0);

  const scrollToSlide = (index: number) => {
    if (index < 0 || index >= totalSlides) return;
    scrollRef.current?.scrollTo({
      x: index * screenWidth,
      animated: true,
    });
    setActiveIndex(index);
    Haptics.selectionAsync();
  };

  const collapseThreadDebates = (threadComments: CommentItem[]) => {
    setCollapsedCommentDebates((current) => collapseDebatesForComments(current, threadComments));
  };

  const stepThreadSlide = (threadRootId: string, direction: -1 | 1, slideCount: number) => {
    const threadComments = getThreadComments(threadRootId);
    const activeId = activeThreadCommentIds[threadRootId];
    const activeIndex = Math.max(0, getThreadSlides(threadRootId).findIndex((slide) => slide.id === activeId));
    const currentIndex = activeId ? activeIndex : 0;
    const nextIndex = Math.max(0, Math.min(currentIndex + direction, slideCount - 1));
    if (nextIndex === currentIndex) return;
    collapseThreadDebates(threadComments);
    handleThreadCarouselPageChange(threadRootId, threadComments, nextIndex);
    requestThreadScroll(threadRootId, nextIndex);
    Haptics.selectionAsync();
  };

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetX = e.nativeEvent.contentOffset.x;
    const index = Math.round(offsetX / screenWidth);
    if (index !== activeIndex && index >= 0 && index < totalSlides) {
      setActiveIndex(index);
    }
  };

  const handleMainScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!rootPost?.id || !hasMoreTopLevel || isLoadingMoreTopLevel) return;
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const distanceFromEnd = contentSize.height - layoutMeasurement.height - contentOffset.y;
    if (distanceFromEnd < 600) void loadMoreTopLevel();
  };

  const prefetchNextThreadImage = (threadComments: CommentItem[], index: number) => {
    if (Platform.OS === 'web') return;
    const nextComment = threadComments[index + 1];
    if (!nextComment?.file || nextComment.file.endsWith('.mp4')) return;

    const uri = `${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/public/files/${nextComment.speaker_id}/${nextComment.file}`;
    void Image.prefetch(uri).catch((error) => {
      console.warn('Could not prefetch the next comment image:', error);
    });
  };

  // Once the replies arrive, the slide being viewed stops being a spinner.
  const showLoadedReply = (threadRootId: string, loaded: CommentItem[], slideIndex: number) => {
    void loadMoreThreadReplies(threadRootId).then((replies) => {
      const reply = replies.find((item) => !loaded.some((comment) => comment.id === item.id));
      if (!reply || lastThreadSlideIndices.current[threadRootId] !== slideIndex) return;
      setActiveThreadCommentIds((ids) => ({ ...ids, [threadRootId]: reply.id }));
    });
  };

  const handleThreadCarouselPageChange = (
    threadRootId: string,
    threadComments: CommentItem[],
    index: number
  ) => {
    const lastSlide = threadComments.length - (unloadedReplies[threadRootId] ? 0 : 1);
    const boundedIndex = Math.max(0, Math.min(index, lastSlide));
    const isLoadingSlide = boundedIndex === threadComments.length;
    const activeCommentId = isLoadingSlide
      ? loadingSlideId(threadRootId)
      : threadComments[boundedIndex]?.id ?? threadRootId;
    setActiveThreadCommentIds((ids) =>
      ids[threadRootId] === activeCommentId
        ? ids
        : { ...ids, [threadRootId]: activeCommentId }
    );

    if (lastThreadSlideIndices.current[threadRootId] === boundedIndex) return;
    if (isLoadingSlide) {
      lastThreadSlideIndices.current[threadRootId] = boundedIndex;
      showLoadedReply(threadRootId, threadComments, boundedIndex);
      return;
    }
    lastThreadSlideIndices.current[threadRootId] = boundedIndex;
    prefetchNextThreadImage(threadComments, boundedIndex);
    if (boundedIndex === 0) return;

    const activeComment = threadComments[boundedIndex];
    if (activeComment) {
      if (threadHasMore(activeComment.id) && !isThreadLoading(activeComment.id) && !threadErrors[activeComment.id]) {
        void loadMoreThreadReplies(activeComment.id);
      }

      const siblings = comments.filter((item) => item.parent_comment_id === activeComment.parent_comment_id);
      const siblingIndex = siblings.findIndex((item) => item.id === activeComment.id);
      const parentId = activeComment.parent_comment_id;
      if (
        parentId &&
        siblingIndex >= Math.max(0, siblings.length - 2) &&
        threadHasMore(parentId) &&
        !isThreadLoading(parentId) &&
        !threadErrors[parentId]
      ) {
        void loadMoreThreadReplies(parentId);
      } else if (
        !parentId &&
        threadHasMore(threadRootId) &&
        !isThreadLoading(threadRootId) &&
        !threadErrors[threadRootId]
      ) {
        void loadMoreThreadReplies(threadRootId);
      }
    }
  };

  const handlePickPhoto = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        quality: 0.8,
      });

      if (!result.canceled && result.assets?.[0]?.uri) {
        setReplyPhoto(result.assets[0].uri);
      }
    } catch (e) {
      console.warn('Pick photo error:', e);
    }
  };

  const handlePickVideo = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Videos,
        allowsEditing: false,
        quality: 0.8,
      });

      if (!result.canceled && result.assets?.[0]?.uri) {
        setReplyVideo(result.assets[0].uri);
      }
    } catch (e) {
      console.warn('Pick video error:', e);
    }
  };

  const handleSubmitCounterOpinion = async () => {
    if (!replyText.trim() && !replyPhoto && !replyVideo) {
      Alert.alert('Please enter your rebuttal', 'Write your counter-opinion before submitting.');
      return;
    }

    if (!currentUser?.id) {
      Alert.alert('Sign in required', 'Please log in to participate in the debate.');
      return;
    }

    try {
      setIsSubmittingReply(true);
      let mediaFilename: string | null = null;

      if (replyPhoto) {
        setIsUploadingMedia(true);
        mediaFilename = await uploadFile(
          currentUser.id,
          replyPhoto,
          'image/jpeg',
          `${Date.now()}-reply.jpg`,
          undefined,
          { feedThumbnail: true }
        );
        setIsUploadingMedia(false);
      } else if (replyVideo) {
        setIsUploadingMedia(true);
        mediaFilename = await uploadFile(
          currentUser.id,
          replyVideo,
          'video/mp4',
          `${Date.now()}-reply.mp4`
        );
        setIsUploadingMedia(false);
      }

      if ((replyPhoto || replyVideo) && !mediaFilename) return;

      const rootId = rootPost?.id || debate?.root_post_id;
      const debateDbId = debate?.id;
      const currentSide = currentUser.id === opUser.id ? 'root' : 'challenger';
      if (!rootId || !debateDbId) throw new Error('This debate is no longer available.');

      const nextRoundNumber = Math.max(
        1,
        ...exchanges.map((exchange) => exchange.roundNumber)
      ) + 1;
      await submitSegment({
        debateId: debateDbId,
        postId: rootId,
        speakerId: currentUser.id,
        text: replyText.trim(),
        file: mediaFilename,
        side: currentSide,
        roundNumber: nextRoundNumber,
      });

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setReplyText('');
      setReplyPhoto('');
      setReplyVideo('');

      // Reload exchanges
      await loadDebateData();
      scrollToSlide(exchanges.length);
    } catch (e: any) {
      console.error('Submit rebuttal exception:', e);
      Alert.alert('Error', e?.message || 'Something went wrong.');
    } finally {
      setIsSubmittingReply(false);
      setIsUploadingMedia(false);
    }
  };

  const isLiked = Boolean(rootPost?.likes?.some((like) => like.user_id === currentUser?.id));

  const setCommentLiked = (commentId: string, userId: string, liked: boolean) => {
    updateComment(commentId, (current) => {
      const currentLikes = current.likes ?? [];
      const alreadyLiked = currentLikes.some((item) => item.user_id === userId);
      if (liked === alreadyLiked) return current;

      return {
        ...current,
        likes: liked
          ? [...currentLikes, { user_id: userId, created_at: new Date().toISOString() }]
          : currentLikes.filter((item) => item.user_id !== userId),
      };
    });
  };

  const addCommentLike = async (comment: CommentItem) => {
    if (!currentUser?.id) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setCommentLiked(comment.id, currentUser.id, true);
    const { error } = await supabase.from('Like').insert({
      user_id: currentUser.id,
      comment_id: comment.id,
      post_text: comment.text || '',
    });
    if (error) {
      setCommentLiked(comment.id, currentUser.id, false);
      console.error('Error liking comment:', error);
    }
  };

  const removeCommentLike = async (comment: CommentItem) => {
    if (!currentUser?.id) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setCommentLiked(comment.id, currentUser.id, false);
    const { error } = await supabase
      .from('Like')
      .delete()
      .eq('user_id', currentUser.id)
      .eq('comment_id', comment.id);
    if (error) {
      setCommentLiked(comment.id, currentUser.id, true);
      console.error('Error unliking comment:', error);
    }
  };

  const setCommentReposted = (commentId: string, userId: string, reposted: boolean) => {
    updateComment(commentId, (current) => {
      const currentReposts = current.reposts ?? [];
      const alreadyReposted = currentReposts.some((item) => item.user_id === userId);
      if (reposted === alreadyReposted) return current;

      return {
        ...current,
        reposts: reposted
          ? [...currentReposts, { user_id: userId, created_at: new Date().toISOString() }]
          : currentReposts.filter((item) => item.user_id !== userId),
      };
    });
  };

  const addCommentRepost = async (comment: CommentItem) => {
    if (!currentUser?.id) return;
    setCommentReposted(comment.id, currentUser.id, true);
    const { error } = await supabase.from('Repost').insert({
      id: Crypto.randomUUID(),
      user_id: currentUser.id,
      comment_id: comment.id,
      post_text: comment.text || '',
    });
    const repostAlreadyExists = error?.code === '23505'
      && error.message.includes('Repost_user_id_comment_id_key');
    if (error && !repostAlreadyExists) {
      setCommentReposted(comment.id, currentUser.id, false);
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
        else setCommentReposted(comment.id, currentUser.id, false);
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
          else setCommentReposted(comment.id, currentUser.id, false);
        }
        Alert.alert('Repost failed', 'Could not add this comment repost to the home feed.');
      }
    }
  };

  const removeCommentRepost = async (comment: CommentItem) => {
    if (!currentUser?.id) return;
    setCommentReposted(comment.id, currentUser.id, false);
    const { error } = await supabase
      .from('Repost')
      .delete()
      .eq('user_id', currentUser.id)
      .eq('comment_id', comment.id);
    if (error) {
      setCommentReposted(comment.id, currentUser.id, true);
      console.error('Error removing repost:', error);
    } else {
      const { error: postError } = await supabase
        .from('Post')
        .delete()
        .eq('source_comment_id', comment.id)
        .eq('repost_user_id', currentUser.id);
      if (postError) console.error('Error removing comment repost post:', postError);
    }
  };

  const openCommentDebates = async (commentId: string) => {
    if (await loadCommentDebates(commentId)) return;
    setCollapsedCommentDebates((current) => ({ ...current, [commentId]: true }));
    Alert.alert('Error', 'The debates could not be loaded. Please try again.');
  };

  const handleCommentDebatePress = (commentId: string) => {
    const isOpening = collapsedCommentDebates[commentId] ?? true;
    setCollapsedCommentDebates((current) => ({ ...current, [commentId]: !isOpening }));
    if (isOpening) void openCommentDebates(commentId);
  };

  const [newCommentText, setNewCommentText] = useState('');
  const [newCommentPhoto, setNewCommentPhoto] = useState('');
  const [newCommentVideo, setNewCommentVideo] = useState('');
  const [isSubmittingComment, setIsSubmittingComment] = useState(false);
  const [showCommentTypeSelection, setShowCommentTypeSelection] = useState(false);
  const [pendingReplyTarget, setPendingReplyTarget] = useState<{ threadRootId: string; commentId: string } | null>(null);
  const [replyMode, setReplyMode] = useState<'comment' | 'debate'>('comment');
  const [replyingTo, setReplyingTo] = useState<{ threadRootId: string; commentId: string } | null>(null);
  const [replyingToDebate, setReplyingToDebate] = useState<{ rootCommentId: string; debateId: string; segmentId: string } | null>(null);
  const [activeThreadCommentIds, setActiveThreadCommentIds] = useState<Record<string, string>>({});
  const [threadCommentHeights, setThreadCommentHeights] = useState<Record<string, number>>({});
  const [threadScrollRequests, setThreadScrollRequests] = useState<Record<string, ThreadScrollRequest>>({});
  const [threadCarouselWidth, setThreadCarouselWidth] = useState(screenWidth);
  const newCommentInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const pendingThreadTargets = useRef<Record<string, { commentId: string; focusAndScroll: boolean }>>({});
  const feedCommentLoadStarted = useRef<string | null>(null);
  const pendingFeedCommentId = useRef<string | null>(null);
  const lastThreadSlideIndices = useRef<Record<string, number>>({});
  const commentsContainerOffset = useRef<number | null>(null);
  const commentThreadOffsets = useRef<Record<string, { y: number; height: number }>>({});
  // Off-screen threads are swapped for blank space of the same height.
  const [offscreenThreadHeights, setOffscreenThreadHeights] = useState<Record<string, number>>({});
  const commentThreadRefs = useRef<Record<string, ComponentRef<typeof View> | null>>({});
  const pendingVerticalThreadScroll = useRef<string | null>(null);
  const pendingHiddenDebateScroll = useRef<string | null>(null);
  const pendingVerticalThreadScrollY = useRef<number | null>(null);
  const verticalThreadScrollFrameScheduled = useRef(false);
  const pendingCommentHighlight = useRef<{ commentId: string; threadRootId: string } | null>(null);
  const nativeThreadScrollRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nativeThreadScrollRetryScheduled = useRef(false);
  const mainScrollContentHeight = useRef(0);
  const mainScrollViewportHeight = useRef(0);
  const mainScrollOffset = useRef(0);
  const threadSlideWidth = threadCarouselWidth;

  const getCommentThreadScrollTarget = useCallback((threadRootId: string) => {
    const threadLayout = commentThreadOffsets.current[threadRootId];
    const commentsTop = commentsContainerOffset.current;
    if (
      !threadLayout ||
      commentsTop === null ||
      !mainScrollViewportHeight.current ||
      !mainScrollContentHeight.current
    ) {
      return null;
    }

    const threadTop = commentsTop + threadLayout.y;
    if (threadTop > mainScrollContentHeight.current) return null;
    const maxScrollY = Math.max(
      0,
      mainScrollContentHeight.current - mainScrollViewportHeight.current
    );
    const targetY = Math.max(0, threadTop - 12);
    return Math.min(targetY, maxScrollY);
  }, []);

  const updateOffscreenThreads = useCallback((scrollY: number) => {
    const viewportHeight = mainScrollViewportHeight.current;
    const commentsTop = commentsContainerOffset.current;
    if (!viewportHeight || commentsTop === null) return;
    const next = findOffscreenThreads(commentThreadOffsets.current, commentsTop, scrollY, viewportHeight);
    setOffscreenThreadHeights((current) => {
      const ids = Object.keys(next);
      const isUnchanged = ids.length === Object.keys(current).length &&
        ids.every((id) => current[id] === next[id]);
      return isUnchanged ? current : next;
    });
  }, []);

  const highlightFeedComment = useCallback((commentId: string, threadRootId: string) => {
    setFeedCommentFocus({ commentId, threadRootId });
  }, []);

  useEffect(() => {
    if (!feedCommentFocus) return;
    if (Platform.OS === 'ios') {
      commentHighlightOpacity.setValue(1);
      const animation = Animated.timing(commentHighlightOpacity, {
        toValue: 0,
        duration: 2000,
        easing: Easing.step1,
        useNativeDriver: true,
        isInteraction: false,
      });
      animation.start(({ finished }) => {
        if (finished) setFeedCommentFocus((current) => current === feedCommentFocus ? null : current);
      });
      return () => animation.stop();
    }

    const timer = setTimeout(() => setFeedCommentFocus(null), 2000);
    return () => clearTimeout(timer);
  }, [commentHighlightOpacity, feedCommentFocus]);

  const finishCommentThreadScroll = useCallback((threadRootId: string) => {
    pendingVerticalThreadScroll.current = null;
    pendingVerticalThreadScrollY.current = null;
    if (nativeThreadScrollRetryTimer.current) {
      clearTimeout(nativeThreadScrollRetryTimer.current);
      nativeThreadScrollRetryTimer.current = null;
    }
    nativeThreadScrollRetryScheduled.current = false;
    const pendingHighlight = pendingCommentHighlight.current;
    if (pendingHighlight?.threadRootId === threadRootId) {
      pendingCommentHighlight.current = null;
      highlightFeedComment(pendingHighlight.commentId, threadRootId);
    }
    if (Platform.OS !== 'web' && commentId) {
      setAcknowledgedCommentJumpId(commentId);
    }
  }, [commentId, highlightFeedComment]);

  const scrollToCommentThread = useCallback((threadRootId: string) => {
    if (pendingVerticalThreadScroll.current !== threadRootId) {
      if (nativeThreadScrollRetryTimer.current) {
        clearTimeout(nativeThreadScrollRetryTimer.current);
        nativeThreadScrollRetryTimer.current = null;
      }
      nativeThreadScrollRetryScheduled.current = false;
      pendingVerticalThreadScrollY.current = null;
    }
    pendingVerticalThreadScroll.current = threadRootId;
    if (!mainScrollRef.current) return;
    if (verticalThreadScrollFrameScheduled.current) return;
    verticalThreadScrollFrameScheduled.current = true;

    requestAnimationFrame(() => {
      verticalThreadScrollFrameScheduled.current = false;
      const threadRootId = pendingVerticalThreadScroll.current;
      if (!threadRootId || !mainScrollRef.current) return;

      const issueScroll = (targetY: number) => {
        if (pendingVerticalThreadScroll.current !== threadRootId || !mainScrollRef.current) return;
        if (Math.abs(mainScrollOffset.current - targetY) <= 16) {
          finishCommentThreadScroll(threadRootId);
          return;
        }
        if (
          pendingVerticalThreadScrollY.current !== null &&
          Math.abs(pendingVerticalThreadScrollY.current - targetY) < 1
        ) return;
        pendingVerticalThreadScrollY.current = targetY;
        updateOffscreenThreads(targetY);
        mainScrollRef.current.scrollTo({ y: targetY, animated: Platform.OS === 'web' });

        if (Platform.OS !== 'web' && !nativeThreadScrollRetryScheduled.current) {
          nativeThreadScrollRetryScheduled.current = true;
          nativeThreadScrollRetryTimer.current = setTimeout(() => {
            nativeThreadScrollRetryTimer.current = null;
            const retryTargetY = pendingVerticalThreadScrollY.current;
            if (
              pendingVerticalThreadScroll.current === threadRootId &&
              retryTargetY !== null &&
              mainScrollRef.current
            ) {
              mainScrollRef.current.scrollTo({ y: retryTargetY, animated: false });
            }
          }, 150);
        }
      };

      const layoutTargetY = getCommentThreadScrollTarget(threadRootId);
      if (layoutTargetY === null) return;

      if (Platform.OS === 'web') {
        issueScroll(layoutTargetY);
        return;
      }

      const threadView = commentThreadRefs.current[threadRootId];
      const scrollContentView = mainScrollRef.current.getInnerViewRef();
      if (!threadView || !scrollContentView) {
        issueScroll(layoutTargetY);
        return;
      }

      threadView.measureLayout(
        scrollContentView,
        (_x, y) => {
          const maxScrollY = Math.max(0, mainScrollContentHeight.current - mainScrollViewportHeight.current);
          issueScroll(Math.min(Math.max(0, y - 12), maxScrollY));
        },
        () => {
          console.error('Could not measure the comment thread position:', threadRootId);
          issueScroll(layoutTargetY);
        }
      );
    });
  }, [finishCommentThreadScroll, getCommentThreadScrollTarget, updateOffscreenThreads]);

  const focusCommentOnScroll = useCallback((targetCommentId: string, threadRootId: string) => {
    setFeedCommentFocus(null);
    pendingCommentHighlight.current = { commentId: targetCommentId, threadRootId };
    scrollToCommentThread(threadRootId);
  }, [scrollToCommentThread]);

  const acknowledgeCommentThreadScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetY = event.nativeEvent.contentOffset.y;
    mainScrollOffset.current = offsetY;
    const pendingThreadRootId = pendingVerticalThreadScroll.current;
    const targetY = pendingVerticalThreadScrollY.current;
    if (!pendingThreadRootId || targetY === null) return;

    if (Math.abs(offsetY - targetY) > 16) return;

    finishCommentThreadScroll(pendingThreadRootId);
  }, [finishCommentThreadScroll]);

  useEffect(() => () => {
    if (nativeThreadScrollRetryTimer.current) clearTimeout(nativeThreadScrollRetryTimer.current);
  }, []);

  const requestThreadScroll = useCallback((threadRootId: string, index: number) => {
    const threadComments = getThreadSlides(threadRootId);
    if (!threadComments.length) return;
    const boundedIndex = Math.max(0, Math.min(index, threadComments.length - 1));
    const offset = boundedIndex * threadSlideWidth;
    setThreadScrollRequests((requests) => ({
      ...requests,
      [threadRootId]: {
        index: boundedIndex,
        offset,
        token: (requests[threadRootId]?.token ?? 0) + 1,
      },
    }));
    setActiveThreadCommentIds((ids) => ({
      ...ids,
      [threadRootId]: threadComments[boundedIndex]?.id ?? threadRootId,
    }));
  }, [getThreadSlides, threadSlideWidth]);

  useEffect(() => {
    Object.entries(pendingThreadTargets.current).forEach(([threadRootId, { commentId: targetCommentId, focusAndScroll }]) => {
      const targetIndex = getThreadComments(threadRootId).findIndex((comment) => comment.id === targetCommentId);
      if (targetIndex < 0) return;

      delete pendingThreadTargets.current[threadRootId];
      requestThreadScroll(threadRootId, targetIndex);
      if (focusAndScroll) {
        focusCommentOnScroll(targetCommentId, threadRootId);
      }
      Haptics.selectionAsync();
    });
  }, [comments, focusCommentOnScroll, getThreadComments, requestThreadScroll, threadSlideWidth]);

  const selectThreadReplyTarget = (threadRootId: string, targetCommentId: string) => {
    setPendingReplyTarget({ threadRootId, commentId: targetCommentId });
    setShowCommentTypeSelection(true);
    Haptics.selectionAsync();
  };

  const navigateToThreadComment = useCallback(async (
    threadRootId: string,
    targetCommentId: string,
    focusAndScroll = true,
  ) => {
    if (!focusAndScroll) {
      pendingCommentHighlight.current = null;
      setFeedCommentFocus(null);
    }

    const targetComment = (comments ?? []).find((comment) => comment.id === targetCommentId);
    if (targetComment) {
      let resolvedThreadRootId = targetComment.id;
      let parentId = targetComment.parent_comment_id ?? null;
      const commentsById = new Map((comments ?? []).map((comment) => [comment.id, comment]));
      const visited = new Set([targetComment.id]);

      while (parentId && !visited.has(parentId)) {
        visited.add(parentId);
        const parent = commentsById.get(parentId);
        resolvedThreadRootId = parent?.id ?? parentId;
        parentId = parent?.parent_comment_id ?? null;
      }

      const threadComments = getThreadComments(resolvedThreadRootId);
      const targetIndex = threadComments.findIndex((comment) => comment.id === targetCommentId);
      if (targetIndex >= 0) {
        requestThreadScroll(resolvedThreadRootId, targetIndex);
        if (focusAndScroll) focusCommentOnScroll(targetCommentId, resolvedThreadRootId);
        Haptics.selectionAsync();
        return;
      }
    }

    const threadComments = getThreadComments(threadRootId);
    const targetIndex = threadComments.findIndex((comment) => comment.id === targetCommentId);
    if (targetIndex >= 0) {
      requestThreadScroll(threadRootId, targetIndex);
      if (focusAndScroll) focusCommentOnScroll(targetCommentId, threadRootId);
      Haptics.selectionAsync();
      return;
    }

    delete pendingThreadTargets.current[threadRootId];
    try {
      const path = await loadCommentPath(targetCommentId);
      const resolvedThreadRootId = path[0]?.id ?? threadRootId;
      pendingThreadTargets.current[resolvedThreadRootId] = { commentId: targetCommentId, focusAndScroll };

      const targetIndex = path.findIndex((comment) => comment.id === targetCommentId);
      if (targetIndex >= 0) {
        const threadIndex = getThreadComments(resolvedThreadRootId).findIndex(
          (comment) => comment.id === targetCommentId
        );
        if (threadIndex >= 0) {
          delete pendingThreadTargets.current[resolvedThreadRootId];
          requestThreadScroll(resolvedThreadRootId, threadIndex);
          if (focusAndScroll) focusCommentOnScroll(targetCommentId, resolvedThreadRootId);
          Haptics.selectionAsync();
        }
      }
    } catch (error) {
      delete pendingThreadTargets.current[threadRootId];
      console.error('Error loading replied-to comment:', error);
      Alert.alert('Error', 'Could not load the comment being replied to.');
    }
  }, [
    comments,
    focusCommentOnScroll,
    getThreadComments,
    loadCommentPath,
    requestThreadScroll,
  ]);

  useEffect(() => {
    if (!commentId) return;
    const targetIsLoaded = (comments ?? []).some((comment) => comment.id === commentId);
    const canStartNativeJump = Platform.OS !== 'web' && targetIsLoaded;
    if ((loading && !canStartNativeJump) || !rootPost?.id) {
      if (!loading && !rootPost?.id && Platform.OS !== 'web') {
        setFailedCommentJumpId(commentId);
      }
      return;
    }

    const requestKey = `${rootPost.id}:${commentId}`;
    if (feedCommentLoadStarted.current === requestKey) return;

    feedCommentLoadStarted.current = requestKey;
    pendingFeedCommentId.current = commentId;
    if (targetIsLoaded) return;

    void loadCommentPath(commentId)
      .then((path) => {
        if (!path.some((comment) => comment.id === commentId)) {
          pendingFeedCommentId.current = null;
          setFailedCommentJumpId(commentId);
        }
      })
      .catch((error) => {
        console.error('Error loading linked feed comment:', error);
        setFailedCommentJumpId(commentId);
        pendingFeedCommentId.current = null;
        Alert.alert('Error', 'Could not load the comment from this repost.');
      });
  }, [commentId, comments, loadCommentPath, loading, rootPost?.id]);

  useEffect(() => {
    const targetCommentId = pendingFeedCommentId.current;
    if (!targetCommentId) return;

    const target = (comments ?? []).find((comment) => comment.id === targetCommentId);
    if (!target) return;

    const commentsById = new Map((comments ?? []).map((comment) => [comment.id, comment]));
    let threadRootId = target.id;
    let parentId = target.parent_comment_id ?? null;
    const visited = new Set([target.id]);

    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      const parent = commentsById.get(parentId);
      threadRootId = parent?.id ?? parentId;
      parentId = parent?.parent_comment_id ?? null;
    }

    pendingFeedCommentId.current = null;
    void navigateToThreadComment(threadRootId, target.id);
  }, [commentId, comments, navigateToThreadComment]);

  const renderThreadCommentCard = (
    comment: CommentItem,
    threadRootId: string,
    isActive: boolean,
    onDebateReply?: (() => void) | null,
    debateReference?: DebateReference,
    isDebateParticipant = false,
    onDebateCardLayout?: (event: LayoutChangeEvent) => void,
    onDebateAuthorLayout?: (event: LayoutChangeEvent) => void,
    commentDebate?: InlineCommentDebate,
  ) => {
    const referenceComment = debateReference?.comment;
    const isDebateComment = Boolean(referenceComment);
    const debateOpponentName = commentDebate && (
      comment.speaker_id === commentDebate.challenger_id
        ? commentDebate.opponent?.username || referenceComment?.speaker?.username
        : commentDebate.challenger?.username
    );
    const isCommentLiked = comment.likes?.some((like) => like.user_id === currentUser?.id);
    const isCommentReposted = comment.reposts?.some((repost: any) => repost.user_id === currentUser?.id);
    const replyTargetId = onDebateReply === undefined && !referenceComment
      ? comment.reply_to_comment_id ?? comment.parent_comment_id
      : null;
    const replyTarget = replyTargetId
      ? comments?.find((item) => item.id === replyTargetId)
      : null;

      const newreplyTargetId = onDebateReply === undefined && !referenceComment
      ? comment.reply_to_comment_id ?? comment.parent_comment_id
      : null;
    const newreplyTarget = newreplyTargetId
      ? comments?.find((item) => item.id === newreplyTargetId)
      : null;
    const avatarUrl = comment.speaker?.avatar
      ? `${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/public/files/${comment.speaker.id}/${comment.speaker.avatar}`
      : null;
    const avatar = avatarUrl ? (
      <Image source={{ uri: avatarUrl }} style={[styles.threadAvatar, !isDebateComment && styles.regularCommentAvatar, !isDebateComment && styles.regularCommentShift]} />
    ) : (
      <View style={[styles.threadGrayAvatar, !isDebateComment && styles.regularCommentAvatar, !isDebateComment && styles.regularCommentShift]}>
        <Text style={styles.threadGrayAvatarText}>{comment.speaker?.username?.[0]?.toUpperCase() || '?'}</Text>
      </View>
    );
    const isFeedCommentHighlighted =
      feedCommentFocus?.threadRootId === threadRootId && feedCommentFocus.commentId === comment.id;
    const showAvatarConnector = !isDebateComment && isActive &&
      Boolean(commentDebates[comment.id]) && !(collapsedCommentDebates[comment.id] ?? true);

    return (
      <View style={[styles.commentSlideWrapper, { width: threadSlideWidth }]}>
        <Animated.View
          onLayout={isDebateComment ? onDebateCardLayout : (event) => {
            const height = event.nativeEvent.layout.height;
            if (height <= 0) return;
            setThreadCommentHeights((current) =>
              current[comment.id] === height ? current : { ...current, [comment.id]: height }
            );
          }}
          style={[
            isDebateComment && styles.debateCard,
            styles.commentThreadCard,
            isDebateComment && styles.inlineDebateCard,
            !isDebateComment && styles.regularCommentLayout,
            feedCommentFocus && !isFeedCommentHighlighted && (
              Platform.OS === 'ios' ? { opacity: commentDimOpacity } : styles.dimmedCommentThreadCard
            ),
            isDebateComment && isFeedCommentHighlighted && styles.highlightedCommentThreadCard,
          ]}
        >
          {showAvatarConnector ? (
            <View
              pointerEvents="none"
              style={[
                styles.debateConnector,
                {
                  left: styles.regularCommentLayout.paddingLeft +
                    styles.regularCommentAvatar.width / 2 + styles.regularCommentShift.left -
                    styles.debateConnector.width / 2,
                  top: styles.commentThreadCard.padding + styles.regularCommentAvatar.height,
                },
              ]}
            />
          ) : null}
          {!isDebateComment && isFeedCommentHighlighted ? (
            <Animated.View
              pointerEvents="none"
              style={[
                StyleSheet.absoluteFill,
                styles.highlightedCommentThreadCard,
                Platform.OS === 'ios' && { opacity: commentHighlightOpacity },
              ]}
            />
          ) : null}
          {!isDebateComment ? avatar : null}
          <View style={!isDebateComment ? [styles.regularCommentContent, styles.regularCommentShift] : undefined}>
          <View style={[styles.cardHeader, styles.threadCardHeader]}>
            <View style={styles.cardAuthorRow} onLayout={isDebateComment ? onDebateAuthorLayout : undefined}>
              <View style={styles.commentAuthor}>
                {isDebateComment ? avatar : null}
                <Text style={[
                  styles.cardAuthorName,
                  Platform.OS === 'web' && styles.webCardAuthorName,
                  isDebateComment && styles.inlineDebateAuthor,
                  isDebateComment && Platform.OS === 'web' && styles.webInlineDebateAuthor,
                ]}>{comment.speaker?.username || 'Unknown'}</Text>
                <Text style={styles.commentTimestamp}>{timeAgo(comment.created_at)}</Text>
            </View>
            </View>
          </View>

          {debateReference ? (
            <Pressable
              onPress={debateReference.onPress}
              accessibilityRole="button"
              accessibilityLabel={debateReference.accessibilityLabel}
              hitSlop={4}
            >
              <Text style={[styles.commentReplyAttribution, styles.debateParticipantLabel]}>
                {`@${comment.speaker?.username || 'user'} is debating @${debateOpponentName || 'user'}`}
              </Text>
            </Pressable>
          ) : null}
          {replyTargetId ? (
            <Pressable
              style={styles.commentReplyContext}
              onPress={() => void navigateToThreadComment(threadRootId, replyTargetId, false)}
              accessibilityRole="button"
              accessibilityLabel={`Go to comment by ${replyTarget?.speaker?.username || 'user'}`}
            >
              <Text style={styles.commentReplyAttribution}>
                 Replying to @{replyTarget?.speaker?.username || 'user'}
              </Text>
              <Text
                style={[styles.commentReplyExcerpt, Platform.OS === 'web' && styles.webCommentReplyExcerpt]}
                numberOfLines={2}
              >
                {replyTarget?.text || (replyTarget?.file?.endsWith('.mp4') ? 'Video' : replyTarget?.file ? 'Photo' : 'View replied-to comment')}
              </Text>
            </Pressable>
          ) : null}
          <Text
            style={[
              styles.cardBodyText,
              styles.threadCardBody,
              Platform.OS === 'web' && styles.webCardBodyText,
              isDebateComment && styles.inlineDebateBody,
              isDebateComment && Platform.OS === 'web' && styles.webInlineDebateBody,
            ]}
          >
            {comment.text || ''}
          </Text>
          {isActive && comment.file ? (
            comment.file.endsWith('.mp4') ? (
              <View style={styles.commentMedia}>
                <PostVideo
                  uri={`${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/public/files/${comment.speaker_id}/${comment.file}`}
                  isVisible={isActive}
                />
              </View>
            ) : (
              <RoundedMediaImage
                uri={`${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/public/files/${comment.speaker_id}/${comment.file}`}
                maxHeight={180}
              />
            )
          ) : null}

          <View style={styles.threadCardFooter}>
            <View style={[styles.threadCardActions, !isDebateComment && styles.regularCommentActions]}>
                {isDebateComment ? (
                  isDebateParticipant ? (
                    <Pressable
                      onPress={onDebateReply ?? undefined}
                      disabled={!onDebateReply}
                      style={[styles.postAction, !onDebateReply && styles.debateReplyDisabled]}
                      accessibilityRole="button"
                      accessibilityLabel="Debate"
                    >
                      <Swords size={scaleMainDebateUiSize(15)} color="#fbbf24" />
                      <Text style={styles.postActionText}>Debate</Text>
                    </Pressable>
                  ) : null
                ) : (
                  <>
                    <Pressable
                      onPress={() => (isCommentLiked ? removeCommentLike(comment) : addCommentLike(comment))}
                      style={[styles.postAction, styles.regularCommentAction]}
                      hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                      accessibilityRole="button"
                      accessibilityLabel={`${isCommentLiked ? 'Unlike' : 'Like'}, ${comment.likes?.length ?? 0}`}
                    >
                      <Heart size={scaleMainDebateUiSize(19)} color={isCommentLiked ? '#ef4444' : '#b0b0b0'} fill={isCommentLiked ? '#ef4444' : 'transparent'} />
                      {(comment.likes?.length ?? 0) > 0 ? (
                        <Text style={[styles.postActionText, styles.regularCommentActionText]} numberOfLines={1}>{comment.likes!.length}</Text>
                      ) : null}
                    </Pressable>
                    <View style={styles.regularCommentActionSpacer} />
                    <Pressable
                      onPress={() => (isCommentReposted ? removeCommentRepost(comment) : addCommentRepost(comment))}
                      style={[styles.postAction, styles.regularCommentAction]}
                      hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                      accessibilityRole="button"
                      accessibilityLabel={`${isCommentReposted ? 'Undo repost' : 'Repost'}, ${comment.reposts?.length ?? 0}`}
                    >
                      <Repeat size={scaleMainDebateUiSize(19)} color={isCommentReposted ? '#22d3ee' : '#b0b0b0'} />
                      {(comment.reposts?.length ?? 0) > 0 ? (
                        <Text style={[styles.postActionText, styles.regularCommentActionText]} numberOfLines={1}>{comment.reposts!.length}</Text>
                      ) : null}
                    </Pressable>
                    <View style={styles.regularCommentActionSpacer} />
                    <Pressable
                      onPress={() => selectThreadReplyTarget(threadRootId, comment.id)}
                      style={[styles.postAction, styles.regularCommentAction]}
                      hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                      accessibilityRole="button"
                      accessibilityLabel="Reply"
                    >
                      <MessageCircle size={scaleMainDebateUiSize(19)} color="#b0b0b0" />
                      <Text style={[styles.postActionText, styles.regularCommentActionText]} numberOfLines={1}>Reply</Text>
                    </Pressable>
                    {comment.has_debates || commentDebates[comment.id]?.length ? (
                      <>
                        <View style={styles.regularCommentActionSpacer} />
                        <Pressable
                          onPress={() => handleCommentDebatePress(comment.id)}
                          style={[styles.postAction, styles.regularCommentAction]}
                          hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                          accessibilityRole="button"
                          accessibilityLabel={(collapsedCommentDebates[comment.id] ?? true) ? 'Show debates' : 'Hide debates'}
                        >
                          <Swords size={scaleMainDebateUiSize(15)} color="#b0b0b0" />
                          <Text style={[styles.postActionText, styles.regularCommentActionText]} numberOfLines={1}>
                            {(collapsedCommentDebates[comment.id] ?? true) ? 'Show debates' : 'Hide debates'}
                          </Text>
                        </Pressable>
                      </>
                    ) : null}
                  </>
                )}
            </View>
          </View>
          </View>
        </Animated.View>
      </View>
    );
  };

  const renderActiveCommentDebates = (
    targetComment: CommentItem | undefined,
    threadRootId: string,
    connectorX: number
  ) => {
    if (!targetComment || (collapsedCommentDebates[targetComment.id] ?? true)) return null;
    const debates = commentDebates[targetComment.id];
    if (!debates) return <ActivityIndicator color="#22d3ee" />;
    if (!debates.length) return null;
    const renderDebate = (debate: InlineCommentDebate, connectToNext: boolean) => {
      const debateComments: DebateThreadComment[] = debate.segments.map((segment) => ({
        id: segment.id,
        post_id: rootPost?.id ?? '',
        speaker_id: segment.speaker_id,
        text: segment.text,
        file: segment.file,
        parent_comment_id: null,
        reply_to_comment_id: null,
        is_debatable: false,
        created_at: segment.created_at,
        speaker: segment.speaker as User | undefined,
        likes: [],
        reposts: [],
        round_number: segment.round_number,
      }));
      const lastSegment = debate.segments[debate.segments.length - 1];
      const nextSpeakerId = !lastSegment
        ? debate.challenger_id
        : lastSegment.side === 'challenger'
          ? debate.opponent_id
          : debate.challenger_id;
      const isDebateParticipant = Boolean(
        currentUser?.id &&
        (currentUser.id === debate.challenger_id ||
          currentUser.id === debate.opponent_id)
      );
      const canReply = Boolean(isDebateParticipant && currentUser?.id === nextSpeakerId);

      return (
        <CommentDebateSection
          key={debate.id}
          targetComment={targetComment}
          width={threadSlideWidth}
          comments={debateComments}
          connectorX={connectorX}
          connectToNext={connectToNext}
          onPressRootComment={(commentId) => {
            void navigateToThreadComment(threadRootId, commentId);
          }}
          renderComment={(debateComment, reference, isActive, onCardLayout, onAuthorLayout) =>
            renderThreadCommentCard(
              debateComment,
              threadRootId,
              isActive,
              canReply && debateComment.id === lastSegment?.id
                ? () => {
                    setReplyingTo(null);
                    setReplyingToDebate({
                      rootCommentId: targetComment.id,
                      debateId: debate.id,
                      segmentId: debateComment.id,
                    });
                    setReplyMode('comment');
                    requestAnimationFrame(() => newCommentInputRef.current?.focus());
                  }
                : null,
              reference,
              isDebateParticipant,
              onCardLayout,
              onAuthorLayout,
              debate
            )
          }
        />
      );
    };

    return (
      <CommentDebateList
        key={targetComment.id}
        debates={debates}
        renderDebate={renderDebate}
        onShowMore={async (nextDebate) => {
          const loaded = await loadDebateSegments(targetComment.id, nextDebate.id);
          if (!loaded) Alert.alert('Error', 'The debate could not be loaded. Please try again.');
          return loaded;
        }}
        onHide={() => {
          pendingHiddenDebateScroll.current = threadRootId;
          setCollapsedCommentDebates((current) => ({ ...current, [targetComment.id]: true }));
        }}
      />
    );
  };

  const pickNewCommentPhoto = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: true,
      quality: 0.8,
    });
    if (!result.canceled && result.assets?.[0]?.uri) {
      setNewCommentPhoto(result.assets[0].uri);
      setNewCommentVideo('');
    }
  };

  const pickNewCommentVideo = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Videos,
      allowsEditing: false,
      quality: 0.8,
    });
    if (!result.canceled && result.assets?.[0]?.uri) {
      setNewCommentVideo(result.assets[0].uri);
      setNewCommentPhoto('');
    }
  };

  const createCommentDebate = async (mediaFilename: string | null) => {
    const targetComment = replyingTo
      ? comments?.find((comment) => comment.id === replyingTo.commentId)
      : null;

    if (!rootPost?.id || !currentUser?.id || !replyingTo || !targetComment) {
      Alert.alert('Cannot start debate', 'The comment being debated could not be found.');
      return;
    }

    if (targetComment.speaker_id === currentUser.id) {
      Alert.alert('Invalid action', 'You cannot debate your own comment.');
      return;
    }
    try {
      await createInlineCommentDebate({
        postId: rootPost.id,
        targetComment,
        challengerId: currentUser.id,
        text: newCommentText.trim(),
        mediaFilename,
      });
      updateComment(targetComment.id, (comment) => ({ ...comment, is_debatable: true, has_debates: true }));
    } catch (error) {
      console.error('Error creating comment-rooted debate:', error);
      Alert.alert(
        'Error',
        error instanceof Error ? error.message : 'The debate could not be started. Please try again.'
      );
      return;
    }

    setCollapsedCommentDebates((current) => ({ ...current, [targetComment.id]: false }));
    void openCommentDebates(targetComment.id);
    setNewCommentText('');
    setNewCommentPhoto('');
    setNewCommentVideo('');
    setReplyingTo(null);
    setReplyMode('comment');
  };

  const submitCommentDebateResponse = async (
    commentDebate: InlineCommentDebate,
    text: string,
    mediaFilename: string | null,
  ) => {
    if (!rootPost?.id || !currentUser?.id) {
      throw new Error('Sign in to respond to this debate.');
    }
    await submitInlineCommentDebateResponse({
      debate: commentDebate,
      postId: rootPost.id,
      currentUserId: currentUser.id,
      text,
      mediaFilename,
    });
  };

  const submitNewComment = async (isDebatable: boolean) => {
    if (!rootPost?.id || !currentUser?.id) {
      Alert.alert('Sign in required', 'Please log in to comment or reply.');
      return;
    }
    if (!newCommentText.trim() && !newCommentPhoto && !newCommentVideo) return;
    if (isDebatable && replyingTo) {
      const targetComment = comments?.find((comment) => comment.id === replyingTo.commentId);
      if (!targetComment) {
        Alert.alert('Cannot start debate', 'The comment being debated could not be found.');
        return;
      }
      if (targetComment.speaker_id === currentUser.id) {
        Alert.alert('Invalid action', 'You cannot debate your own comment.');
        return;
      }
    }

    try {
      setIsSubmittingComment(true);
      let mediaFilename: string | null = null;

      if (newCommentPhoto) {
        mediaFilename = await uploadFile(currentUser.id, newCommentPhoto, 'image/jpeg', createCommentMediaFilename('jpg'), undefined, { feedThumbnail: true });
      } else if (newCommentVideo) {
        mediaFilename = await uploadFile(currentUser.id, newCommentVideo, 'video/mp4', createCommentMediaFilename('mp4'));
      }

      if ((newCommentPhoto || newCommentVideo) && !mediaFilename) return;

      if (replyingToDebate) {
        const commentDebate = commentDebates[replyingToDebate.rootCommentId]
          ?.find((item) => item.id === replyingToDebate.debateId);
        if (!commentDebate) {
          Alert.alert('Cannot reply', 'This debate is no longer available.');
          return;
        }
        await submitCommentDebateResponse(commentDebate, newCommentText.trim(), mediaFilename);
        setNewCommentText('');
        setNewCommentPhoto('');
        setNewCommentVideo('');
        setReplyingToDebate(null);
        setReplyMode('comment');
        return;
      }

      if (isDebatable && replyingTo) {
        await createCommentDebate(mediaFilename);
        return;
      }

      // Earlier replies load first so the new one is added after them.
      if (replyingTo) await loadMoreThreadReplies(replyingTo.threadRootId);

      const { data, error } = await supabase.from('Comment').insert({
        id: Crypto.randomUUID(),
        post_id: rootPost.id,
        parent_comment_id: replyingTo?.threadRootId ?? null,
        reply_to_comment_id: replyingTo?.commentId ?? null,
        speaker_id: currentUser.id,
        text: newCommentText.trim(),
        file: mediaFilename,
        is_debatable: isDebatable,
      }).select('*, speaker:User!speaker_id(id,username,avatar), likes:Like(user_id,created_at), reposts:Repost(user_id,created_at)').single();

      if (error) {
        console.error('Error posting comment:', error);
        Alert.alert('Error', 'Could not post your comment.');
        return;
      }

      setNewCommentText('');
      setNewCommentPhoto('');
      setNewCommentVideo('');
      setReplyingTo(null);
      setReplyMode('comment');
      addComment(data as unknown as CommentItem);
    } catch (error) {
      console.error('Error submitting comment:', error);
      Alert.alert('Error', error instanceof Error ? error.message : 'Could not submit your comment.');
    } finally {
      setIsSubmittingComment(false);
    }
  };

  const isNewCommentDisabled =
    (!newCommentText.trim() && !newCommentPhoto && !newCommentVideo) || isSubmittingComment;

  const chooseCommentType = (isDebatable: boolean) => {
    setShowCommentTypeSelection(false);
    if (pendingReplyTarget) {
      setReplyingTo(pendingReplyTarget);
      setReplyingToDebate(null);
      setPendingReplyTarget(null);
      setReplyMode(isDebatable ? 'debate' : 'comment');
      requestAnimationFrame(() => newCommentInputRef.current?.focus());
    }
  };

  const handleComposerSubmit = () => {
    if (isNewCommentDisabled) return;
    if (replyingTo || replyingToDebate) {
      void submitNewComment(replyMode === 'debate');
      return;
    }
    void submitNewComment(false);
  };

  const replyingToComment = replyingTo
    ? comments.find((comment) => comment.id === replyingTo.commentId)
    : null;
  const replyingToDebateSegment = replyingToDebate
    ? commentDebates[replyingToDebate.rootCommentId]
      ?.find((item) => item.id === replyingToDebate.debateId)?.segments.find(
        (segment) => segment.id === replyingToDebate.segmentId
      )
    : null;

  const handleToggleLike = async () => {
    if (!rootPost?.id || !currentUser?.id) {
      Alert.alert('Sign in required', 'Please log in to like this post.');
      return;
    }

    if (isLiked) {
      await supabase.from('Like').delete().eq('user_id', currentUser.id).eq('post_id', rootPost.id);
      setRootPost((post) =>
        post
          ? { ...post, likes: (post.likes || []).filter((like) => like.user_id !== currentUser.id) }
          : post
      );
    } else {
      const { error } = await supabase.from('Like').insert({
        user_id: currentUser.id,
        post_id: rootPost.id,
        post_text: rootPost.text,
      });
      if (!error) {
        setRootPost((post) =>
          post
            ? { ...post, likes: [...(post.likes || []), { user_id: currentUser.id }] }
            : post
        );
      }
    }
  };

  const handleToggleRepost = async () => {
    if (!rootPost?.id || !currentUser?.id) {
      Alert.alert('Sign in required', 'Please log in to repost this post.');
      return;
    }

    if (isReposted) {
      const { error: feedPostError } = await supabase
        .from('Post')
        .delete()
        .eq('parent_id', rootPost.id)
        .eq('repost_user_id', currentUser.id);
      const { error: repostError } = await supabase
        .from('Repost')
        .delete()
        .eq('post_id', rootPost.id)
        .eq('user_id', currentUser.id);
      if (!feedPostError && !repostError) {
        setIsReposted(false);
        setRepostCount((count) => Math.max(0, count - 1));
      }
      return;
    }

    const { error: repostError } = await supabase.from('Repost').insert({
      id: Crypto.randomUUID(),
      user_id: currentUser.id,
      post_id: rootPost.id,
      post_text: rootPost.text,
    });
    if (repostError) {
      console.error('Error creating repost record:', repostError);
      return;
    }

    const { error: feedPostError } = await supabase.from('Post').insert({
      id: Crypto.randomUUID(),
      user_id: rootPost.user_id,
      parent_id: rootPost.id,
      text: rootPost.text,
      file: rootPost.file,
      repost_user_id: currentUser.id,
    });
    if (feedPostError) {
      await supabase.from('Repost').delete().eq('post_id', rootPost.id).eq('user_id', currentUser.id);
      console.error('Error creating repost feed entry:', feedPostError);
      return;
    }
    if (!repostError && !feedPostError) {
      setIsReposted(true);
      setRepostCount((count) => count + 1);
    }
  };

  const totalVotes = opVotes + challengerVotes;
  const opPercentage = totalVotes > 0 ? (opVotes / totalVotes) * 100 : 50;
  const hasStartedDebate = Boolean(
    debate && (activeDebateSegments.length > 0 || debate.challenger_text?.trim() || debate.challenger_file)
  );
  const canShowNativeCommentJump = Platform.OS !== 'web'
    && Boolean(commentId && rootPost?.id && (comments ?? []).some((comment) => comment.id === commentId));
  const isNativeCommentJumpPending = Platform.OS !== 'web'
    && Boolean(commentId)
    && acknowledgedCommentJumpId !== commentId
    && failedCommentJumpId !== commentId;

  return (
    <View style={[styles.screen, Platform.OS === 'web' && styles.webColumn]}>
      <SafeAreaView style={styles.safeArea}>
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          keyboardVerticalOffset={Platform.OS === 'ios' ? 8 : 0}
        >
          {/* Top Header */}
          <View style={styles.topHeader}>
            <Pressable onPress={() => router.back()} style={styles.headerBackButton} hitSlop={12}>
              <ArrowLeft size={scaleMainDebateUiSize(19)} color="#fff" />
            </Pressable>

            <Text style={styles.topHeaderTitle}>{hasStartedDebate ? 'Debate' : 'Post'}</Text>

            <View style={{ width: scaleMainDebateUiSize(36) }} />
          </View>

          {loading && !canShowNativeCommentJump ? (
            <View style={styles.loadingContainer}>
              <ActivityIndicator size="large" color="#22c55e" />
            </View>
          ) : (
            <>
            <ScrollView
              ref={Platform.OS === 'web' ? mainScrollRef : undefined}
              scrollViewRef={Platform.OS !== 'web' ? mainScrollRef : undefined}
              contentContainerStyle={styles.mainScrollContent}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              onScrollBeginDrag={() => Keyboard.dismiss()}
              onScroll={(event) => {
                acknowledgeCommentThreadScroll(event);
                handleMainScroll(event);
                updateOffscreenThreads(event.nativeEvent.contentOffset.y);
              }}
              onScrollEndDrag={(event) => updateOffscreenThreads(event.nativeEvent.contentOffset.y)}
              onMomentumScrollEnd={(event) => updateOffscreenThreads(event.nativeEvent.contentOffset.y)}
              scrollEventThrottle={100}
              onLayout={(event) => {
                mainScrollViewportHeight.current = event.nativeEvent.layout.height;
                const pendingThreadRootId = pendingVerticalThreadScroll.current;
                if (pendingThreadRootId) scrollToCommentThread(pendingThreadRootId);
              }}
              onContentSizeChange={(_, height) => {
                mainScrollContentHeight.current = height;
                // Wait for the debates to leave the layout so the target is clamped to the new height.
                const hiddenDebateThreadId = pendingHiddenDebateScroll.current;
                if (hiddenDebateThreadId) {
                  pendingHiddenDebateScroll.current = null;
                  const targetY = getCommentThreadScrollTarget(hiddenDebateThreadId);
                  if (targetY !== null) {
                    updateOffscreenThreads(targetY);
                    mainScrollRef.current?.scrollTo({ y: targetY, animated: true });
                  }
                }
                const pendingThreadRootId = pendingVerticalThreadScroll.current;
                if (pendingThreadRootId) scrollToCommentThread(pendingThreadRootId);
              }}
              refreshControl={(
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={handleRefresh}
                  tintColor="#22d3ee"
                  colors={['#22d3ee']}
                />
              )}
            >
              {/* Carousel Section (Horizontal swipeable opinion cards) */}
              <View style={styles.carouselContainer}>
                {debateTargetComment ? (
                  <View style={styles.debateTargetCard}>
                    <View style={styles.debateTargetHeading}>
                      <Swords size={scaleMainDebateUiSize(14)} color="#fbbf24" />
                      <Text style={styles.debateTargetLabel}>DEBATING THIS COMMENT</Text>
                    </View>
                    <Text style={styles.debateTargetAuthor}>
                      @{debateTargetComment.speaker?.username || 'user'}
                    </Text>
                    {debateTargetComment.text ? (
                      <Text style={styles.debateTargetText}>{debateTargetComment.text}</Text>
                    ) : null}
                    {debateTargetComment.file ? (
                      debateTargetComment.file.endsWith('.mp4') ? (
                        <View style={styles.debateTargetMedia}>
                          <PostVideo
                            uri={`${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/public/files/${debateTargetComment.speaker_id}/${debateTargetComment.file}`}
                            isVisible={activeIndex === 0}
                          />
                        </View>
                      ) : (
                        <RoundedMediaImage
                          uri={`${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/public/files/${debateTargetComment.speaker_id}/${debateTargetComment.file}`}
                          maxHeight={180}
                        />
                      )
                    ) : null}
                  </View>
                ) : null}
                <ScrollView
                  ref={scrollRef}
                  horizontal
                  pagingEnabled
                  contentContainerStyle={Platform.OS === 'web' ? styles.webDebateCarouselContent : undefined}
                  showsHorizontalScrollIndicator={false}
                  onScroll={onScroll}
                  scrollEventThrottle={16}
                  decelerationRate="fast"
                  snapToInterval={screenWidth}
                  snapToAlignment="center"
                  style={[
                    styles.horizontalScrollView,
                    { width: screenWidth },
                    Platform.OS === 'web' && styles.webDebateCarousel,
                  ]}
                >
                  {loading && exchanges.length === 0 ? (
                    <View style={[styles.cardWrapper, { width: screenWidth, minHeight: 200 }]}>
                      <ActivityIndicator size="large" color="#22c55e" />
                    </View>
                  ) : null}
                  {/* Render existing exchanges */}
                  {exchanges.map((item, index) => {
                    return (
                      <View key={item.id} style={[styles.cardWrapper, styles.nonDebateCardWrapper, { width: screenWidth }, Platform.OS === 'web' && styles.webCardWrapper]}>
                        <View style={styles.nonDebatePost}>
                          <View style={[styles.exchangeContentPanel, Platform.OS === 'web' && styles.webExchangeContentPanel]}>
                            <View style={[styles.nonDebateAuthorRow, Platform.OS === 'web' && styles.webNonDebateAuthorRow]}>
                              {item.avatar ? (
                                <Image
                                  source={{
                                    uri: `${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/public/files/${item.speakerId}/${item.avatar}`,
                                  }}
                                  style={[styles.nonDebateAvatar, Platform.OS === 'web' && styles.webNonDebateAvatar]}
                                />
                              ) : (
                                <View style={[styles.nonDebateAvatarFallback, Platform.OS === 'web' && styles.webNonDebateAvatar]}>
                                  <Text style={[styles.nonDebateAvatarText, Platform.OS === 'web' && styles.webNonDebateAvatarText]}>
                                    {item.speakerName?.[0]?.toUpperCase() || '?'}
                                  </Text>
                                </View>
                              )}
                              <Text style={[styles.nonDebateAuthorName, Platform.OS === 'web' && styles.webNonDebateAuthorName]}>{item.speakerName}</Text>
                              <Text style={[styles.nonDebateTimestamp, Platform.OS === 'web' && styles.webNonDebateTimestamp]}>{timeAgo(item.createdAt)}</Text>
                              {debate ? (
                                <View
                                  style={[
                                    styles.exchangeSideTag,
                                    item.side === 'root' ? styles.exchangeSideTagOriginal : styles.exchangeSideTagCounter,
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.exchangeSideTagText,
                                      item.side === 'root' ? styles.exchangeSideTagOriginalText : styles.exchangeSideTagCounterText,
                                    ]}
                                  >
                                    {item.side === 'root' ? 'ORIGINAL' : 'COUNTER'}
                                  </Text>
                                </View>
                              ) : null}
                            </View>
                            {item.text ? (
                              <Text style={[styles.nonDebateBodyText, Platform.OS === 'web' && styles.webNonDebateBodyText]}>
                                {item.text}
                              </Text>
                            ) : null}
                            {item.file ? (
                              item.file.endsWith('.mp4') ? (
                                <View style={styles.nonDebateMedia}>
                                  <PostVideo
                                    uri={`${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/public/files/${item.speakerId}/${item.file}`}
                                    isVisible={activeIndex === index}
                                  />
                                </View>
                              ) : (
                                <RoundedMediaImage
                                  uri={`${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/public/files/${item.speakerId}/${item.file}`}
                                  maxHeight={200}
                                />
                              )
                            ) : null}
                          </View>
                        </View>
                      </View>
                    );
                  })}

                  {/* FINAL SLIDE: Render ONLY if it is currently the logged-in user's debate and turn */}
                  {isCurrentUserTurn ? (
                    <View style={[styles.cardWrapper, { width: screenWidth }, Platform.OS === 'web' && styles.webCardWrapper]}>
                      <View style={[styles.debateCard, Platform.OS === 'web' && styles.webDebateCard, styles.inputCardBorder]}>
                        {Platform.OS !== 'web' ? (
                          <BlurView intensity={28} tint="dark" style={StyleSheet.absoluteFill} />
                        ) : null}
                        <LinearGradient
                          colors={['rgba(34, 211, 238, 0.05)', 'rgba(0, 0, 0, 0.4)']}
                          style={StyleSheet.absoluteFill}
                          pointerEvents="none"
                        />

                        {/* Header for next turn */}
                        <View style={styles.cardHeader}>
                          <View style={styles.cardAuthorRow}>
                            <Text style={[styles.cardAuthorName, Platform.OS === 'web' && styles.webCardAuthorName]}>Your Counter-Opinion</Text>
                            <View style={styles.cardSideTagActive}>
                              <Text style={styles.cardSideTagActiveText}>NEXT ROUND</Text>
                            </View>
                          </View>
                        </View>

                        <View style={[styles.inputCardBody, Platform.OS === 'web' && styles.webInputCardBody]}>
                          <TextInput
                            style={styles.rebuttalTextInput}
                            placeholder="Reply to the counter-argument..."
                            placeholderTextColor="#64748b"
                            multiline
                            value={replyText}
                            onChangeText={setReplyText}
                          />

                          {/* Attached Photo Preview */}
                          {replyPhoto ? (
                            <View style={styles.composerMediaPreview}>
                              <Image
                                source={{ uri: replyPhoto }}
                                style={styles.composerMediaThumb}
                              />
                              <Pressable
                                onPress={() => setReplyPhoto('')}
                                style={styles.removeMediaBtn}
                              >
                                <X size={scaleMainDebateUiSize(14)} color="#fff" />
                              </Pressable>
                            </View>
                          ) : null}

                          {/* Attached Video Preview */}
                          {replyVideo ? (
                            <View style={styles.composerMediaPreview}>
                              <PostVideo uri={replyVideo} isVisible={true} />
                              <Pressable
                                onPress={() => setReplyVideo('')}
                                style={styles.removeMediaBtn}
                              >
                                <X size={scaleMainDebateUiSize(14)} color="#fff" />
                              </Pressable>
                            </View>
                          ) : null}

                          {/* Actions row inside input slide */}
                          <View style={styles.inputCardActions}>
                            <View style={styles.inputMediaButtons}>
                              <Pressable onPress={handlePickPhoto} style={styles.mediaActionBtn}>
                                <ImageIcon size={scaleMainDebateUiSize(17)} color="#94a3b8" />
                              </Pressable>
                              <Pressable onPress={handlePickVideo} style={styles.mediaActionBtn}>
                                <VideoIcon size={scaleMainDebateUiSize(17)} color="#94a3b8" />
                              </Pressable>
                            </View>

                            <Pressable
                              onPress={handleSubmitCounterOpinion}
                              disabled={isSubmittingReply || isUploadingMedia}
                              style={({ pressed }) => [
                                styles.submitCounterBtn,
                                pressed && { opacity: 0.8 },
                              ]}
                            >
                              {isSubmittingReply || isUploadingMedia ? (
                                <ActivityIndicator size="small" color="#fff" />
                              ) : (
                                <>
                                  <Text style={styles.submitCounterBtnText}>Post Counter</Text>
                                  <Send size={scaleMainDebateUiSize(14)} color="#fff" />
                                </>
                              )}
                            </Pressable>
                          </View>
                        </View>
                      </View>
                    </View>
                  ) : null}
                </ScrollView>

                {Platform.OS === 'web' && totalSlides > 1 ? (
                  <View pointerEvents="box-none" style={styles.webCarouselArrows}>
                    <Pressable
                      onPress={() => scrollToSlide(activeIndex - 1)}
                      disabled={activeIndex <= 0}
                      accessibilityRole="button"
                      accessibilityLabel="Previous debate card"
                      style={[styles.webCarouselArrow, styles.webCarouselArrowLeft, activeIndex <= 0 && styles.webCarouselArrowDisabled]}
                    >
                      <ChevronLeft size={scaleMainDebateUiSize(19)} color="#fff" />
                    </Pressable>
                    <Pressable
                      onPress={() => scrollToSlide(activeIndex + 1)}
                      disabled={activeIndex >= totalSlides - 1}
                      accessibilityRole="button"
                      accessibilityLabel="Next debate card"
                      style={[styles.webCarouselArrow, styles.webCarouselArrowRight, activeIndex >= totalSlides - 1 && styles.webCarouselArrowDisabled]}
                    >
                      <ChevronRight size={scaleMainDebateUiSize(19)} color="#fff" />
                    </Pressable>
                  </View>
                ) : null}

                {/* Pagination Dots (Synced with active slide) */}
                <View style={styles.paginationRow}>
                  <View style={styles.dotsIndicatorContainer}>
                    {Array.from({ length: totalSlides }).map((_, idx) => {
                      const isActive = idx === activeIndex;
                      return (
                        <Pressable
                          key={idx}
                          onPress={() => scrollToSlide(idx)}
                          style={[
                            styles.dot,
                            isActive && styles.dotActive,
                          ]}
                        />
                      );
                    })}
                  </View>
                </View>
              </View>

              <View style={styles.postActionsRow}>
                <Pressable onPress={handleToggleLike} style={styles.postAction}>
                  <Heart
                    size={scaleMainDebateUiSize(19)}
                    color={isLiked ? '#ef4444' : '#b0b0b0'}
                    fill={isLiked ? '#ef4444' : 'transparent'}
                  />
                  {(rootPost?.likes?.length || 0) > 0 ? (
                    <Text style={styles.postActionText}>{rootPost?.likes?.length}</Text>
                  ) : null}
                </Pressable>
                <Pressable
                  onPress={() => mainScrollRef.current?.scrollToEnd({ animated: true })}
                  style={styles.postAction}
                >
                  <MessageCircle size={scaleMainDebateUiSize(19)} color="#b0b0b0" />
                  {commentsCount > 0 ? (
                    <Text style={styles.postActionText}>{commentsCount}</Text>
                  ) : null}
                </Pressable>
                <Pressable onPress={handleToggleRepost} style={styles.postAction}>
                  <Repeat size={scaleMainDebateUiSize(19)} color={isReposted ? '#22d3ee' : '#b0b0b0'} />
                  {repostCount > 0 ? (
                    <Text style={styles.postActionText}>{repostCount}</Text>
                  ) : null}
                </Pressable>
              </View>

              {/* Debate Separator Line extending edge-to-edge */}
              <View style={styles.fullWidthDivider} />

              {/* Comments Section */}
              <View
                style={styles.commentsContainer}
                onLayout={(event) => {
                  commentsContainerOffset.current = event.nativeEvent.layout.y;
                  const pendingThreadRootId = pendingVerticalThreadScroll.current;
                  if (pendingThreadRootId) scrollToCommentThread(pendingThreadRootId);
                }}
              >
                {!(comments ?? []).some((comment) => !comment.parent_comment_id) ? (
                  <Text style={styles.noCommentsText}>No comments yet.</Text>
                ) : (
                  rankedTopLevelComments.map((comment) => {
                    const threadComments = getThreadComments(comment.id);
                    const activeThreadCommentId = activeThreadCommentIds[comment.id];
                    const threadSlides = getThreadSlides(comment.id);
                    const activeThreadIndex = Math.max(
                      0,
                      threadSlides.findIndex((item) => item.id === activeThreadCommentId)
                    );
                    // Undefined while the spinner slide is showing.
                    const activeThreadComment: CommentItem | undefined = threadComments[activeThreadIndex];
                    const unloadedReplyCount = unloadedReplies[comment.id] ?? 0;
                    const showReplyPrompt = activeThreadIndex === 0 && threadSlides.length > 1;
                    // One dot per reply, without listing more unloaded ones than a first page holds.
                    const dotCount = Math.max(
                      threadSlides.length,
                      Math.min(threadComments.length + unloadedReplyCount, 13)
                    );
                    const renderSlide = (slide: { id: string }) => {
                      if (slide.id !== loadingSlideId(comment.id)) {
                        return renderThreadCommentCard(
                          slide as CommentItem,
                          comment.id,
                          activeThreadCommentId
                            ? activeThreadCommentId === slide.id
                            : slide.id === comment.id
                        );
                      }
                      return (
                        <View
                          style={[
                            styles.replyLoadingSlide,
                            { width: threadSlideWidth, height: threadCommentHeights[comment.id] },
                          ]}
                        >
                          {threadErrors[comment.id] ? (
                            <Pressable
                              onPress={() => showLoadedReply(comment.id, threadComments, threadComments.length)}
                              accessibilityRole="button"
                              accessibilityLabel="Retry loading replies"
                            >
                              <Text style={styles.replyPromptText}>Could not load replies. Tap to retry.</Text>
                            </Pressable>
                          ) : (
                            <ActivityIndicator color="#22d3ee" />
                          )}
                        </View>
                      );
                    };
                    const isDebateExpanded = Boolean(
                      activeThreadComment &&
                      commentDebates[activeThreadComment.id] &&
                      !(collapsedCommentDebates[activeThreadComment.id] ?? true)
                    );
                    const avatarConnectorX =
                      threadSlideWidth * (100 - COMMENT_CARD_WIDTH_PERCENT) / 200 +
                      styles.regularCommentLayout.paddingLeft + styles.regularCommentAvatar.width / 2 +
                      styles.regularCommentShift.left;
                    const webWindowStart = Math.max(0, activeThreadIndex - 1);
                    const webWindowEnd = Math.min(threadSlides.length, activeThreadIndex + 2);
                    // Threads that were swiped or opened stay mounted so they keep their state.
                    const placeholderHeight = activeThreadIndex === 0 &&
                      !threadScrollRequests[comment.id] &&
                      threadComments.every((item) => collapsedCommentDebates[item.id] ?? true)
                      ? offscreenThreadHeights[comment.id]
                      : undefined;
                    const threadViewProps = {
                      ref: (view: ComponentRef<typeof View> | null) => {
                        commentThreadRefs.current[comment.id] = view;
                      },
                      onLayout: (event: LayoutChangeEvent) => {
                        const { y, height } = event.nativeEvent.layout;
                        commentThreadOffsets.current[comment.id] = { y, height };
                        // A reorder can move blank space into view without any scrolling.
                        if (placeholderHeight !== undefined) updateOffscreenThreads(mainScrollOffset.current);
                        if (pendingVerticalThreadScroll.current === comment.id) {
                          scrollToCommentThread(comment.id);
                        }
                      },
                    };

                    if (placeholderHeight !== undefined) {
                      return (
                        <View
                          key={comment.id}
                          {...threadViewProps}
                          style={[styles.commentThread, { height: placeholderHeight }]}
                        />
                      );
                    }

                    return (
                      <View
                        key={comment.id}
                        {...threadViewProps}
                        style={styles.commentThread}
                      >
                        <View
                          style={styles.commentCarouselViewport}
                          onLayout={(event) => {
                            const width = event.nativeEvent.layout.width;
                            if (width > 0 && width !== threadCarouselWidth) setThreadCarouselWidth(width);
                          }}
                        >
                          <CommentThreadScroller
                            width={threadSlideWidth}
                            height={threadCommentHeights[activeThreadComment?.id ?? comment.id]}
                            items={threadSlides}
                            extraData={[feedCommentFocus, threadErrors[comment.id]]}
                            slideCount={threadSlides.length}
                            request={threadScrollRequests[comment.id]}
                            onUserScrollBegin={() => {
                              // Start fetching as soon as the swipe begins.
                              if (unloadedReplyCount) void loadMoreThreadReplies(comment.id, true);
                              collapseThreadDebates(threadComments);
                              pendingCommentHighlight.current = null;
                              setFeedCommentFocus(null);
                            }}
                            renderItem={renderSlide}
                            onScrollPositionChange={(offset) => {
                              const index = Math.round(offset / threadSlideWidth);
                              handleThreadCarouselPageChange(comment.id, threadComments, index);
                            }}
                            onLayout={(event) => {
                              const activeIndex = Math.max(
                                0,
                                threadComments.findIndex((item) => item.id === activeThreadCommentId)
                              );
                              prefetchNextThreadImage(threadComments, activeIndex);
                              // Without a reply count, fetch now to learn whether there are replies.
                              if (
                                replyCounts[comment.id] === undefined &&
                                threadComments.length === 1 &&
                                threadHasMore(comment.id) &&
                                !isThreadLoading(comment.id) &&
                                !threadErrors[comment.id]
                              ) {
                                void loadMoreThreadReplies(comment.id, true);
                              }
                            }}
                            onMomentumScrollEnd={(event) => {
                              const offset = event.nativeEvent.contentOffset.x;
                              const index = Math.round(offset / threadSlideWidth);
                              handleThreadCarouselPageChange(comment.id, threadComments, index);
                            }}
                          >
                            {Platform.OS === 'web' ? (
                              <>
                                {webWindowStart > 0 ? (
                                  <View style={{ width: webWindowStart * threadSlideWidth }} />
                                ) : null}
                                {threadSlides.slice(webWindowStart, webWindowEnd).map((item) => (
                                  <Fragment key={item.id}>{renderSlide(item)}</Fragment>
                                ))}
                              </>
                            ) : null}
                          </CommentThreadScroller>
                          {Platform.OS === 'web' && threadSlides.length > 1 ? (
                            <View pointerEvents="box-none" style={styles.webCarouselArrows}>
                              <Pressable
                                onPress={() => stepThreadSlide(comment.id, -1, threadSlides.length)}
                                disabled={activeThreadIndex <= 0}
                                accessibilityRole="button"
                                accessibilityLabel="Previous comment"
                                style={[styles.webCarouselArrow, styles.webCarouselArrowLeft, activeThreadIndex <= 0 && styles.webCarouselArrowDisabled]}
                              >
                                <ChevronLeft size={scaleMainDebateUiSize(17)} color="#fff" />
                              </Pressable>
                              <Pressable
                                onPress={() => stepThreadSlide(comment.id, 1, threadSlides.length)}
                                disabled={activeThreadIndex >= threadSlides.length - 1}
                                accessibilityRole="button"
                                accessibilityLabel="Next comment"
                                style={[styles.webCarouselArrow, styles.webCarouselArrowRight, activeThreadIndex >= threadSlides.length - 1 && styles.webCarouselArrowDisabled]}
                              >
                                <ChevronRight size={scaleMainDebateUiSize(17)} color="#fff" />
                              </Pressable>
                            </View>
                          ) : null}
                        </View>
                        <View style={[
                          styles.threadPagination,
                          styles.commentPaginationRow,
                          isDebateExpanded ? styles.connectedThreadPagination : styles.compactCommentPagination,
                          !isDebateExpanded && threadSlides.length > 1 && styles.replyPagination,
                        ]}>
                          {isDebateExpanded ? (
                            <View
                              pointerEvents="none"
                              style={[styles.debateConnector, { left: avatarConnectorX - styles.debateConnector.width / 2 }]}
                            />
                          ) : null}
                          <View style={styles.commentThreadDots}>
                            {Array.from({ length: dotCount }).map((_, index) => (
                              <View
                                key={index}
                                style={[
                                  styles.threadDot,
                                  index === activeThreadIndex && styles.threadDotActive,
                                ]}
                              />
                            ))}
                          </View>
                          {showReplyPrompt ? (
                            Platform.OS === 'web' ? (
                              <Pressable
                                onPress={() => {
                                  pendingCommentHighlight.current = null;
                                  setFeedCommentFocus(null);
                                  stepThreadSlide(comment.id, 1, threadSlides.length);
                                }}
                                style={styles.replyPrompt}
                                hitSlop={4}
                                accessibilityRole="button"
                                accessibilityLabel="View replies"
                              >
                                <Text style={styles.replyPromptText}>View replies</Text>
                                <ChevronRight size={scaleMainDebateUiSize(11)} color="#888" />
                              </Pressable>
                            ) : (
                              <View style={styles.replyPrompt}>
                                <Text style={styles.replyPromptText}>Swipe for replies</Text>
                                <ChevronRight size={scaleMainDebateUiSize(11)} color="#888" />
                              </View>
                            )
                          ) : null}
                        </View>
                        {renderActiveCommentDebates(activeThreadComment, comment.id, avatarConnectorX)}
                        <View style={styles.commentDivider} />
                      </View>
                    );
                  })
                )}
              </View>
            </ScrollView>

            {/* Add a comment - pinned to the bottom, always visible while scrolling */}
            <View style={styles.newCommentBox}>
              <View style={styles.newCommentComposer}>
                {currentUser?.avatar ? (
                  <Image
                    source={{ uri: `${process.env.EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/public/files/${currentUser.id}/${currentUser.avatar}` }}
                    style={styles.newCommentAvatar}
                  />
                ) : (
                  <View style={styles.newCommentGrayAvatar}>
                    <Text style={styles.grayCircleText}>
                      {currentUser?.username?.[0]?.toUpperCase() || '?'}
                    </Text>
                  </View>
                )}
                <View style={styles.newCommentContent}>
                  {replyingTo || replyingToDebate ? (
                    <View style={styles.newCommentReplyingRow}>
                      <Text style={styles.newCommentReplyingText}>
                        {replyingToDebate
                          ? `Responding in debate with @${replyingToDebateSegment?.speaker?.username || 'user'}`
                          : `Replying to @${replyingToComment?.speaker?.username || 'user'}`}
                      </Text>
                      <Pressable
                        onPress={() => {
                          setReplyingTo(null);
                          setReplyingToDebate(null);
                          setReplyMode('comment');
                        }}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel="Cancel reply"
                      >
                        <X size={scaleMainDebateUiSize(15)} color="#71767b" />
                      </Pressable>
                    </View>
                  ) : null}
                  {newCommentPhoto ? (
                    <Image source={{ uri: newCommentPhoto }} style={styles.newCommentPreview} />
                  ) : null}
                  <TextInput
                    ref={newCommentInputRef}
                    style={styles.newCommentInput}
                    placeholder={
                      replyingToDebate
                        ? 'Write your debate response...'
                        : replyingTo
                        ? replyMode === 'debate'
                          ? 'Write your opening refutal...'
                          : 'Write a reply...'
                        : 'Write a comment...'
                    }
                    placeholderTextColor="#71767b"
                    multiline
                    value={newCommentText}
                    onChangeText={setNewCommentText}
                  />
                  <View style={styles.newCommentFooter}>
                    <Pressable onPress={pickNewCommentPhoto} accessibilityRole="button" accessibilityLabel="Add photo">
                      <ImageIcon size={scaleMainDebateUiSize(17)} color="#b0b0b0" />
                    </Pressable>
                    <Pressable onPress={pickNewCommentVideo} accessibilityRole="button" accessibilityLabel="Add video">
                      <VideoIcon size={scaleMainDebateUiSize(17)} color="#b0b0b0" />
                    </Pressable>
                    <Pressable
                      onPress={handleComposerSubmit}
                      disabled={isNewCommentDisabled}
                      style={[styles.newCommentSubmit, { opacity: isNewCommentDisabled ? 0.5 : 1 }]}
                    >
                      <Text style={styles.newCommentSubmitText}>
                        {isSubmittingComment
                          ? replyingToDebate
                            ? 'Responding...'
                            : replyMode === 'debate' ? 'Starting...' : 'Posting...'
                          : replyingToDebate
                            ? 'Respond'
                            : replyingTo
                            ? replyMode === 'debate' ? 'Debate' : 'Reply'
                            : 'Post'}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              </View>
            </View>
            <Modal
              transparent
              animationType="fade"
              visible={showCommentTypeSelection}
              onRequestClose={() => {
                setShowCommentTypeSelection(false);
                setPendingReplyTarget(null);
              }}
              statusBarTranslucent
            >
              <View style={styles.commentTypeModalBackdrop}>
                <View style={styles.commentTypeModal}>
                  <Pressable
                    onPress={() => chooseCommentType(false)}
                    style={styles.commentTypeOption}
                    accessibilityRole="button"
                  >
                    <Text style={styles.commentTypeOptionText}>
                      Reply
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => chooseCommentType(true)}
                    style={styles.commentTypeOption}
                    accessibilityRole="button"
                  >
                    <Text style={styles.commentTypeOptionText}>Debate</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      setShowCommentTypeSelection(false);
                      setPendingReplyTarget(null);
                    }}
                    style={styles.commentTypeCancel}
                    accessibilityRole="button"
                  >
                    <Text style={styles.commentTypeCancelText}>Cancel</Text>
                  </Pressable>
                </View>
              </View>
            </Modal>
            </>
          )}
          {isNativeCommentJumpPending ? (
            <View
              pointerEvents="auto"
              style={[StyleSheet.absoluteFill, styles.loadingContainer, { backgroundColor: '#0f0f0f' }]}
            >
              <ActivityIndicator size="large" color="#22c55e" />
            </View>
          ) : null}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

const styles = createCompactStyleSheet(
  {
  screen: {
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
  safeArea: {
    flex: 1,
  },
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  topHeaderTitle: {
    color: '#ffffff',
    fontSize: 17,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  headerBackButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
  },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mainScrollContent: {
    paddingBottom: 40,
  },
  carouselContainer: {
    marginTop: 56,
    alignItems: 'center',
    position: 'relative',
  },
  debateTargetCard: {
    width: '90%',
    marginBottom: 12,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(251, 191, 36, 0.45)',
    backgroundColor: 'rgba(251, 191, 36, 0.08)',
  },
  debateTargetHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 6,
  },
  debateTargetLabel: {
    color: '#fbbf24',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  debateTargetAuthor: {
    color: '#d4d4d4',
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 4,
  },
  debateTargetText: {
    color: '#fff',
    fontSize: 14,
    lineHeight: 20,
  },
  debateTargetMedia: {
    width: '100%',
    marginTop: 8,
    borderRadius: 10,
    overflow: 'hidden',
  },
  horizontalScrollView: {
    width: '100%',
  },
  webDebateCarouselContent: {
    alignItems: 'flex-start',
  },
  webDebateCarousel: {
    flexGrow: 0,
  },
  cardWrapper: {
    width: '100%',
    paddingHorizontal: 16,
    justifyContent: 'center',
    alignItems: 'center',
  },
  webCardWrapper: {
    alignSelf: 'flex-start',
    justifyContent: 'flex-start',
  },
  nonDebateCardWrapper: {
    alignItems: 'stretch',
  },
  nonDebatePost: {
    width: '100%',
  },
  nonDebateAuthorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
  },
  webNonDebateAuthorRow: {
    marginBottom: 8,
  },
  exchangeSideTag: {
    marginLeft: 'auto',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  exchangeSideTagOriginal: {
    backgroundColor: 'rgba(168, 85, 247, 0.15)',
  },
  exchangeSideTagCounter: {
    backgroundColor: 'rgba(34, 211, 238, 0.15)',
  },
  exchangeSideTagText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  exchangeSideTagOriginalText: {
    color: '#c084fc',
  },
  exchangeSideTagCounterText: {
    color: '#22d3ee',
  },
  nonDebateAvatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    marginRight: 8,
  },
  webNonDebateAvatar: {
    width: 30,
    height: 30,
    borderRadius: 15,
    marginRight: 6,
  },
  nonDebateAvatarFallback: {
    width: 36,
    height: 36,
    borderRadius: 18,
    marginRight: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#444',
  },
  nonDebateAvatarText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  webNonDebateAvatarText: {
    fontSize: 12,
  },
  nonDebateAuthorName: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
  },
  webNonDebateAuthorName: {
    fontSize: 13,
    fontWeight: '500',
  },
  nonDebateTimestamp: {
    color: '#888',
    fontSize: 12,
    marginLeft: 6,
  },
  webNonDebateTimestamp: {
    fontSize: 11,
    marginLeft: 4,
  },
  nonDebateBodyText: {
    color: '#fff',
    fontSize: 16.5,
    lineHeight: 23.5,
  },
  webNonDebateBodyText: {
    fontSize: 14.5,
    lineHeight: 1.36,
  },
  exchangeContentPanel: {
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.12)',
    backgroundColor: '#181818',
  },
  webExchangeContentPanel: {
    padding: 10,
    borderRadius: 12,
  },
  nonDebateMedia: {
    width: '100%',
    borderRadius: 10,
    marginTop: 8,
    overflow: 'hidden',
  },
  debateCard: {
    width: '100%',
    minHeight: 140,
    borderRadius: 14,
    padding: 16,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.12)',
    backgroundColor: '#181818',
    justifyContent: 'space-between',
  },
  webDebateCard: {
    minHeight: 0,
    padding: 12,
    justifyContent: 'flex-start',
    alignSelf: 'flex-start',
    flexGrow: 0,
  },
  opCardBorder: {
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  challengerCardBorder: {
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  inputCardBorder: {
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
  cardHeader: {
    marginBottom: 12,
  },
  cardAuthorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cardAuthorName: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700',
  },
  cardSideTag: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  cardSideTagOp: {
    backgroundColor: 'rgba(168, 85, 247, 0.15)',
  },
  cardSideTagChallenger: {
    backgroundColor: 'rgba(34, 211, 238, 0.15)',
  },
  cardSideTagText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  cardSideTagActive: {
    backgroundColor: 'rgba(34, 211, 238, 0.2)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  cardSideTagActiveText: {
    color: '#22d3ee',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  cardBodyText: {
    color: '#e5e7eb',
    fontSize: 14.5,
    lineHeight: 22,
    marginBottom: 10,
  },
  webCardBodyText: {
    color: '#fff',
    fontSize: 12.5,
    lineHeight: 1.36,
    marginBottom: 2,
  },
  webCardAuthorName: {
    fontSize: 13,
    fontWeight: '500',
  },
  webCommentReplyExcerpt: {
    fontSize: 12.5,
    lineHeight: 1.35,
  },
  cardMediaContainer: {
    width: '100%',
    height: 140,
    borderRadius: 10,
    overflow: 'hidden',
    marginBottom: 10,
  },
  cardMediaImage: {
    width: '100%',
    height: 140,
    borderRadius: 10,
    marginBottom: 10,
  },
  webCardMedia: {
    height: 110,
    marginBottom: 6,
  },
  webInputCardBody: {
    flex: 0,
  },
  cardTimestamp: {
    color: '#888888',
    fontSize: 11,
    fontWeight: '500',
    marginTop: 2,
  },
  inputCardBody: {
    flex: 1,
    justifyContent: 'space-between',
  },
  rebuttalTextInput: {
    color: '#ffffff',
    fontSize: 14.5,
    lineHeight: 21,
    minHeight: 64,
    textAlignVertical: 'top',
    paddingHorizontal: 0,
    paddingVertical: 2,
  },
  composerMediaPreview: {
    position: 'relative',
    width: 100,
    height: 100,
    borderRadius: 10,
    overflow: 'hidden',
    marginVertical: 8,
  },
  composerMediaThumb: {
    width: '100%',
    height: '100%',
  },
  removeMediaBtn: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.8)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  inputCardActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#333333',
  },
  inputMediaButtons: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  mediaActionBtn: {
    padding: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
  },
  submitCounterBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#1a1a1a',
    borderWidth: 1,
    borderColor: '#333333',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20,
  },
  submitCounterBtnText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '700',
  },
  paginationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
    marginBottom: 4,
  },
  webCarouselArrows: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
  },
  webCarouselArrow: {
    position: 'absolute',
    top: '50%',
    width: 34,
    height: 34,
    marginTop: -17,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(24, 24, 24, 0.92)',
    borderWidth: 1,
    borderColor: '#3a3a3a',
    zIndex: 2,
  },
  webCarouselArrowLeft: {
    left: 6,
  },
  webCarouselArrowRight: {
    right: 6,
  },
  webCarouselArrowDisabled: {
    opacity: 0.35,
  },
  postActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 36,
    paddingHorizontal: 16,
    marginTop: 4,
  },
  postAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  postActionText: {
    color: '#a1a1aa',
    fontSize: 12,
    fontWeight: '600',
  },
  dotsIndicatorContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: '#454545',
  },
  dotActive: {
    backgroundColor: 'rgba(34, 211, 238, 0.65)',
  },
  fullWidthDivider: {
    height: 1,
    backgroundColor: '#222222',
    marginTop: 12,
    width: '100%',
  },
  commentsContainer: {
    paddingTop: 13,
    paddingBottom: 24,
  },
  commentThread: {
    marginBottom: 8,
    position: 'relative',
  },
  commentDebateSection: {
    width: '100%',
    alignItems: 'center',
  },
  debateConnector: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 1,
    backgroundColor: 'rgba(34, 211, 238, 0.65)',
  },
  debateConnectorBranch: {
    position: 'absolute',
    height: 1,
    backgroundColor: 'rgba(34, 211, 238, 0.65)',
  },
  debateReplyConnectorBranch: {
    backgroundColor: 'rgba(250, 204, 21, 0.65)',
  },
  commentCarouselViewport: {
    width: '100%',
    position: 'relative',
  },
  commentSlideWrapper: {
    paddingHorizontal: 0,
    justifyContent: 'center',
    alignItems: 'stretch',
  },
  commentThreadCard: {
    width: `${COMMENT_CARD_WIDTH_PERCENT}%`,
    alignSelf: 'center',
    minHeight: 0,
    justifyContent: 'flex-start',
    padding: 9,
  },
  inlineDebateCard: {
    width: `${INLINE_DEBATE_CARD_WIDTH_PERCENT}%`,
    alignSelf: 'flex-end',
    marginRight: `${INLINE_DEBATE_CARD_MARGIN_PERCENT}%`,
    padding: 6.5,
  },
  inlineDebateAuthor: {
    fontSize: 14.25,
  },
  webInlineDebateAuthor: {
    fontSize: 12.25,
  },
  inlineDebateBody: {
    fontSize: 13.75,
    lineHeight: 20,
  },
  webInlineDebateBody: {
    fontSize: 11.75,
    lineHeight: 1.36,
  },
  regularCommentLayout: {
    paddingLeft: 1,
    paddingBottom: 4,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    borderWidth: 0,
    borderColor: 'transparent',
    shadowOpacity: 0,
    elevation: 0,
  },
  regularCommentContent: {
    flex: 1,
    minWidth: 0,
  },
  regularCommentShift: {
    left: -14,
  },
  dimmedCommentThreadCard: {
    opacity: 0.4,
  },
  highlightedCommentThreadCard: {
    borderColor: '#22d3ee',
    borderWidth: 2,
    shadowColor: '#22d3ee',
    shadowOpacity: 0.35,
    shadowRadius: 8,
    elevation: 4,
  },
  commentAuthor: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  commentTimestamp: {
    color: '#888888',
    fontSize: 11,
  },
  commentReplyAttribution: {
    color: '#22d3ee',
    fontSize: 11,
    fontWeight: '600',
  },
  debateParticipantLabel: {
    marginBottom: 5,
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
  threadAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
  },
  regularCommentAvatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
  },
  threadGrayAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#444',
    alignItems: 'center',
    justifyContent: 'center',
  },
  threadGrayAvatarText: {
    color: 'white',
    fontSize: 12,
    fontWeight: '600',
  },
  threadCardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  threadCardActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  regularCommentActions: {
    marginHorizontal: -4,
    marginTop: 6,
    paddingHorizontal: 4,
    flex: 1,
    flexWrap: 'nowrap',
    gap: 0,
  },
  regularCommentAction: {
    paddingHorizontal: 0,
    flexShrink: 1,
    minWidth: 0,
  },
  regularCommentActionText: {
    flexShrink: 1,
  },
  regularCommentActionSpacer: {
    flexBasis: 0,
    flexGrow: 1,
    minWidth: 8,
    maxWidth: 20,
  },
  debateReplyDisabled: {
    opacity: 0.4,
  },
  threadPagination: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
    minHeight: 12,
    marginTop: 6,
    marginBottom: 6,
  },
  compactCommentPagination: {
    minHeight: 5,
    marginBottom: 2,
  },
  commentPaginationRow: {
    flexWrap: 'wrap',
  },
  inlineDebatePagination: {
    width: `${INLINE_DEBATE_CARD_WIDTH_PERCENT}%`,
    alignSelf: 'flex-end',
    marginRight: `${INLINE_DEBATE_CARD_MARGIN_PERCENT}%`,
  },
  commentThreadDots: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  replyPagination: {
    minHeight: 14,
  },
  replyLoadingSlide: {
    minHeight: 80,
    alignItems: 'center',
    justifyContent: 'center',
  },
  replyPrompt: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  replyPromptText: {
    color: '#888',
    fontSize: 10,
  },
  connectedThreadPagination: {
    width: '100%',
    minHeight: 16,
    marginTop: 0,
    marginBottom: 0,
    paddingHorizontal: '14%',
  },
  threadDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: '#454545',
  },
  threadDotActive: {
    backgroundColor: 'rgba(34, 211, 238, 0.65)',
  },
  debateThreadDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: '#454545',
  },
  debateThreadDotActive: {
    backgroundColor: '#fbbf24',
  },
  threadCardHeader: {
    marginBottom: 3,
  },
  threadCardBody: {
    marginBottom: 2,
  },
  threadMediaContainer: {
    width: '100%',
    height: 80,
    borderRadius: 10,
    overflow: 'hidden',
    marginBottom: 4,
  },
  threadMediaImage: {
    width: '100%',
    height: 80,
    borderRadius: 10,
    marginBottom: 4,
  },
  commentMedia: {
    width: '100%',
    borderRadius: 10,
    overflow: 'hidden',
    marginTop: 8,
  },
  noCommentsText: {
    color: '#71767b',
    fontSize: 14,
    fontWeight: '500',
    textAlign: 'center',
    marginTop: 16,
  },
  newCommentBox: {
    backgroundColor: '#0f0f0f',
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 10,
  },
  commentTypeModalBackdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
  },
  commentTypeModal: {
    width: '100%',
    maxWidth: 220,
    padding: 8,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#333',
    backgroundColor: '#181818',
  },
  commentTypeTitle: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '700',
  },
  commentTypeDescription: {
    color: '#a1a1aa',
    fontSize: 14,
    lineHeight: 20,
    marginTop: 6,
    marginBottom: 16,
  },
  commentTypeOption: {
    minHeight: 40,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 10,
    borderRadius: 14,
    backgroundColor: '#222',
    marginTop: 4,
  },
  commentTypeOptionText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
  },
  commentTypeCancel: {
    alignItems: 'center',
    paddingVertical: 12,
    marginTop: 4,
  },
  commentTypeCancelText: {
    color: '#a1a1aa',
    fontSize: 14,
    fontWeight: '600',
  },
  newCommentComposer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: '#181818',
    borderRadius: 22,
    borderWidth: 1,
    borderColor: '#303030',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  newCommentAvatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    marginRight: 10,
    marginTop: 3,
  },
  newCommentGrayAvatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#444',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 10,
    marginTop: 3,
  },
  newCommentContent: { flex: 1, minWidth: 0 },
  newCommentReplyingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 22,
    marginBottom: 3,
  },
  newCommentReplyingText: {
    color: '#858b94',
    fontSize: 12,
    fontWeight: '500',
  },
  newCommentPreview: { width: 90, height: 90, borderRadius: 10, marginBottom: 8 },
  newCommentInput: {
    color: 'white',
    fontSize: 14,
    minHeight: 36,
    maxHeight: 100,
    paddingVertical: 7,
    textAlignVertical: 'top',
  },
  newCommentFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginTop: 8,
  },
  commentDivider: {
    height: 1,
    backgroundColor: '#222',
    marginTop: 8,
    width: '100%',
    alignSelf: 'center',
  },
  newCommentSubmit: {
    marginLeft: 'auto',
    backgroundColor: 'white',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  newCommentSubmitText: { color: '#0f0f0f', fontWeight: '600', fontSize: 13 },
  postCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: '#0f0f0f',
    borderRadius: 18,
    marginHorizontal: 10,
    marginTop: 10,
    padding: 10,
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
    lineHeight: 22,
    marginBottom: 5,
  },
  likeGroup: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  likeCount: {
    color: '#b0b0b0',
    fontSize: 13,
    fontWeight: '600',
    marginLeft: 1,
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
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 4,
    gap: 24,
  },
  actionIcon: {
    padding: 4,
  },
  actionIconDebateButton: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1a1a1a',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#333',
  },
  buttonContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  buttonText: {
    color: '#b0b0b0',
    fontSize: 11,
    fontWeight: '700',
  },
  },
  MAIN_DEBATE_SIZE_SCALE,
  MAIN_DEBATE_UNSCALED_INDICATORS,
);