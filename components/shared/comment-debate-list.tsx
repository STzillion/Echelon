import { Text } from '@/components/ui/text';
import type { InlineCommentDebate } from '@/hooks/use-debate';
import { createCompactStyleSheet } from '@/lib/compact-ui';
import React, { useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';

export function collapseDebatesForComments(
  current: Record<string, boolean>,
  comments: readonly { id: string }[]
) {
  let next = current;
  comments.forEach((comment) => {
    if (current[comment.id] === false) {
      if (next === current) next = { ...current };
      next[comment.id] = true;
    }
  });
  return next;
}

export function CommentDebateList({
  debates,
  renderDebate,
  onShowMore,
  onHide,
}: {
  debates: InlineCommentDebate[];
  renderDebate: (debate: InlineCommentDebate, connectToNext: boolean) => ReactNode;
  onShowMore: (debate: InlineCommentDebate) => Promise<boolean>;
  onHide: () => void;
}) {
  const [visibleCount, setVisibleCount] = useState(1);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const visibleDebates = debates.slice(0, visibleCount);

  const showMore = async () => {
    setIsLoadingMore(true);
    if (await onShowMore(debates[visibleCount])) setVisibleCount((count) => count + 1);
    setIsLoadingMore(false);
  };

  return (
    <View>
      {visibleDebates.map((debate, index) => renderDebate(debate, index < visibleDebates.length - 1))}
      {visibleCount < debates.length ? (
        <Pressable
          onPress={() => void showMore()}
          disabled={isLoadingMore}
          style={styles.action}
          accessibilityRole="button"
          accessibilityLabel="Show more debates"
        >
          <Text style={styles.actionText}>{isLoadingMore ? 'Loading…' : 'Show more debates'}</Text>
        </Pressable>
      ) : null}
      <Pressable
        onPress={onHide}
        style={styles.action}
        accessibilityRole="button"
        accessibilityLabel="Hide debates"
      >
        <Text style={styles.actionText}>Hide debates</Text>
      </Pressable>
    </View>
  );
}

const styles = createCompactStyleSheet({
  action: {
    alignSelf: 'center',
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  actionText: {
    color: '#a1a1aa',
    fontSize: 12,
    fontWeight: '600',
  },
});
