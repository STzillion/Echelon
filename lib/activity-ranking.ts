export type ActivitySignal = {
  created_at?: string | null;
  weight: number;
};

export const ActivityWeight = {
  like: 1,
  reply: 2,
  repost: 2.5,
} as const;

const ActivityHalfLifeInMs = 24 * 60 * 60 * 1000;
export const AuthorRecentContentWindowInMs = 30 * 60 * 1000;

export function getActivityScore(
  contentCreatedAt: string,
  signals: ActivitySignal[],
  now = Date.now()
) {
  const contentCreatedAtMs = Date.parse(contentCreatedAt);

  return signals.reduce((score, signal) => {
    const signalCreatedAtMs = signal.created_at ? Date.parse(signal.created_at) : NaN;
    const createdAtMs = Number.isFinite(signalCreatedAtMs)
      ? signalCreatedAtMs
      : contentCreatedAtMs;
    if (!Number.isFinite(createdAtMs)) return score;

    const ageMs = Math.max(0, now - createdAtMs);
    return score + signal.weight * Math.pow(0.5, ageMs / ActivityHalfLifeInMs);
  }, 0);
}

export function isRecentAuthorContent(createdAt: string, now = Date.now()) {
  const createdAtMs = Date.parse(createdAt);
  if (!Number.isFinite(createdAtMs)) return false;

  const ageMs = now - createdAtMs;
  return ageMs >= 0 && ageMs <= AuthorRecentContentWindowInMs;
}
