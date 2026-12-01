WITH ranked_comment_segments AS (
  SELECT
    segment.id,
    ROW_NUMBER() OVER (
      PARTITION BY segment.debate_id
      ORDER BY segment.round_number, segment.created_at, segment.id
    ) + 1 AS normalized_round_number
  FROM "DebateSegment" AS segment
  JOIN "Debate" AS debate ON debate.id = segment.debate_id
  WHERE debate.root_comment_id IS NOT NULL
)
UPDATE "DebateSegment" AS segment
SET round_number = ranked_comment_segments.normalized_round_number
FROM ranked_comment_segments
WHERE segment.id = ranked_comment_segments.id;
