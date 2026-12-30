-- Adds reply_count to ranked_comment_threads so replies can be loaded on swipe
-- instead of when the page opens. The ranking itself is unchanged:
--
-- comment score = sum of weight * 0.5 ^ (age / 24h) over the comment's activity:
--   like 1, reply 2, debate segment 2, repost 2.5
-- thread score  = best comment score + 0.25 * (all other comment scores)
--
-- The viewer's newest top-level comment from the last 30 minutes is listed first.
-- Pass the returned as_of back when paging so later pages use the same ranking.

-- The return columns change, which CREATE OR REPLACE cannot do.
DROP FUNCTION IF EXISTS ranked_comment_threads(TEXT, TEXT, TIMESTAMP, INTEGER, INTEGER);

CREATE FUNCTION ranked_comment_threads(
  p_post_id TEXT,
  p_viewer_id TEXT DEFAULT NULL,
  p_as_of TIMESTAMP DEFAULT NULL,
  p_limit INTEGER DEFAULT 12,
  p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (comment_id TEXT, thread_score DOUBLE PRECISION, reply_count INTEGER, as_of TIMESTAMP)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  WITH RECURSIVE params AS (
    SELECT COALESCE(p_as_of, timezone('utc', now())) AS as_of
  ),
  thread_comments AS (
    SELECT c.id AS root_id, c.id, c.created_at, NULL::TEXT AS target_id
    FROM "Comment" c, params p
    WHERE c.post_id = p_post_id AND c.parent_comment_id IS NULL AND c.created_at <= p.as_of
    UNION ALL
    -- A reply counts towards the comment it answers.
    SELECT t.root_id, r.id, r.created_at, COALESCE(r.reply_to_comment_id, r.parent_comment_id)
    FROM thread_comments t
    JOIN "Comment" r ON r.parent_comment_id = t.id
    CROSS JOIN params p
    WHERE r.created_at <= p.as_of
  ),
  signals AS (
    SELECT l.comment_id, l.created_at, 1.0::DOUBLE PRECISION AS weight
    FROM "Like" l
    JOIN thread_comments t ON t.id = l.comment_id
    UNION ALL
    SELECT rp.comment_id, rp.created_at, 2.5
    FROM "Repost" rp
    JOIN thread_comments t ON t.id = rp.comment_id
    UNION ALL
    SELECT t.target_id, t.created_at, 2
    FROM thread_comments t
    WHERE t.target_id IS NOT NULL
    UNION ALL
    SELECT d.root_comment_id, s.created_at, 2
    FROM "Debate" d
    JOIN thread_comments t ON t.id = d.root_comment_id
    JOIN "DebateSegment" s ON s.debate_id = d.id
  ),
  comment_scores AS (
    SELECT
      t.root_id,
      COALESCE(SUM(
        s.weight * power(
          0.5::DOUBLE PRECISION,
          GREATEST(EXTRACT(EPOCH FROM (p.as_of - s.created_at))::DOUBLE PRECISION, 0) / 86400
        )
      ), 0) AS score
    FROM thread_comments t
    CROSS JOIN params p
    LEFT JOIN signals s ON s.comment_id = t.id AND s.created_at <= p.as_of
    GROUP BY t.root_id, t.id
  ),
  thread_scores AS (
    SELECT
      root_id,
      MAX(score) + 0.25 * (SUM(score) - MAX(score)) AS score,
      (COUNT(*) - 1)::INTEGER AS reply_count
    FROM comment_scores
    GROUP BY root_id
  ),
  pinned AS (
    SELECT c.id
    FROM "Comment" c, params p
    WHERE c.post_id = p_post_id
      AND c.parent_comment_id IS NULL
      AND c.speaker_id = p_viewer_id
      AND c.created_at BETWEEN p.as_of - INTERVAL '30 minutes' AND p.as_of
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT 1
  )
  SELECT ts.root_id, ts.score::DOUBLE PRECISION, ts.reply_count, p.as_of
  FROM thread_scores ts
  JOIN "Comment" c ON c.id = ts.root_id
  CROSS JOIN params p
  ORDER BY
    ts.root_id IN (SELECT id FROM pinned) DESC,
    ts.score DESC,
    c.created_at DESC,
    ts.root_id DESC
  LIMIT p_limit
  OFFSET p_offset
$$;

NOTIFY pgrst, 'reload schema';
