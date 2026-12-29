export type DebateSegmentActivity = { created_at: string };

// Add this to a Comment select to fetch the light debate data in the same request:
// which comments have debates and when their segments were posted.
// Full content is loaded when debates are opened.
export const COMMENT_DEBATE_SELECT =
  'debates:Debate!root_comment_id(segments:DebateSegment(created_at))';

type DebateActivity = { segments?: DebateSegmentActivity[] | null };

// Groups the segments from all of a comment's debates together.
// This only gathers the data. The caller decides how much each segment weighs.
export function withDebateActivity<T extends object>(row: T) {
  const { debates, ...comment } = row as T & { debates?: DebateActivity | DebateActivity[] | null };
  // Supabase returns a single object instead of a list if the database still
  // limits each comment to one debate.
  const list = Array.isArray(debates) ? debates : debates ? [debates] : [];
  return {
    ...comment,
    has_debates: list.length > 0,
    debate_segments: list.flatMap((debate) => debate.segments ?? []),
  };
}
