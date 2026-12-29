type ThreadedComment = { id: string; parent_comment_id?: string | null };

// Groups every comment under the top of its thread in one pass, keeping the given order.
export function groupCommentsByThread<T extends ThreadedComment>(comments: readonly T[]) {
  const parentIds = new Map(comments.map((comment) => [comment.id, comment.parent_comment_id]));
  const threads = new Map<string, T[]>();

  comments.forEach((comment) => {
    let rootId = comment.id;
    const visited = new Set([rootId]);
    let parentId = comment.parent_comment_id;
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      rootId = parentId;
      parentId = parentIds.get(parentId);
    }

    const thread = threads.get(rootId);
    if (thread) thread.push(comment);
    else threads.set(rootId, [comment]);
  });

  return threads;
}

// Returns the heights of threads more than one screen above or below the visible area.
export function findOffscreenThreads(
  layouts: Record<string, { y: number; height: number }>,
  containerTop: number,
  scrollY: number,
  viewportHeight: number
) {
  const offscreen: Record<string, number> = {};
  Object.entries(layouts).forEach(([id, { y, height }]) => {
    const top = containerTop + y;
    if (top + height < scrollY - viewportHeight || top > scrollY + viewportHeight * 2) {
      offscreen[id] = height;
    }
  });
  return offscreen;
}
