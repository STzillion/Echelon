DROP INDEX "Debate_root_comment_id_key";

CREATE INDEX "Debate_root_comment_id_idx" ON "Debate"("root_comment_id");
