import { supabase } from '@/lib/supabase';

export type DebateSegmentActivity = { created_at: string };

// Loads the light debate data that goes with comments: whether a comment has debates
// and when their segments were posted. Full content is loaded when debates are opened.
// Segments aren't linked to a comment directly 
// so they are fetched in two steps and then matched back to their comment.
// This only gathers the data. The caller decides how much each segment weighs.
export async function attachDebateSegments<T extends { id: string }>(
  comments: T[]
): Promise<(T & { has_debates?: boolean; debate_segments?: DebateSegmentActivity[] })[]> {
  // Nothing to look up, so skip the database calls.
  if (!comments.length) return comments;

  //find every debate started on any of these comments.
  // A comment can have more than one.
  // On errors the comments still load, just without the missing debate data.
  const { data: debates, error: debatesError } = await supabase
    .from('Debate')
    .select('id,root_comment_id')
    .in('root_comment_id', comments.map((comment) => comment.id));
  if (debatesError) {
    console.error('Error loading comment debate activity:', debatesError);
    return comments;
  }
  if (!debates?.length) return comments;

  // fetch the segments of those debates in a single query.
  // Only the timestamp is needed for ranking, since activity decays with age.
  const { data: segments, error: segmentsError } = await supabase
    .from('DebateSegment')
    .select('debate_id,created_at')
    .in('debate_id', debates.map((debate) => debate.id));
  if (segmentsError) console.error('Error loading comment debate activity:', segmentsError);

  // a segment only knows its debate, so map each debate to its comment
  // and group the segments from all of a comment's debates together.
  const commentIdByDebateId = new Map(debates.map((debate) => [debate.id, debate.root_comment_id]));
  const debatedCommentIds = new Set(commentIdByDebateId.values());
  return comments.map((comment) => ({
    ...comment,
    has_debates: debatedCommentIds.has(comment.id),
    debate_segments: (segments ?? []).filter(
      (segment) => commentIdByDebateId.get(segment.debate_id) === comment.id
    ),
  }));
}
