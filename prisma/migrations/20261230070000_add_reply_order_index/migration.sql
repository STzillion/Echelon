-- Finds a thread's earliest replies without sorting the whole thread.
CREATE INDEX "Comment_parent_comment_id_created_at_idx" ON "Comment"("parent_comment_id", "created_at");
