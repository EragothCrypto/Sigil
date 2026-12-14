-- Run as the restricted cleanup role, in a short transaction.
WITH expired_sessions AS (
  DELETE FROM sigil_cloud.sessions
  WHERE expires_at <= CURRENT_TIMESTAMP AND digest IN (
    SELECT digest FROM sigil_cloud.sessions
    WHERE expires_at <= CURRENT_TIMESTAMP ORDER BY expires_at, digest LIMIT 500
  )
  RETURNING 1
), expired_attempts AS (
  DELETE FROM sigil_cloud.oidc_attempts
  WHERE expires_at <= CURRENT_TIMESTAMP AND digest IN (
    SELECT digest FROM sigil_cloud.oidc_attempts
    WHERE expires_at <= CURRENT_TIMESTAMP ORDER BY expires_at, digest LIMIT 500
  )
  RETURNING 1
)
SELECT (SELECT count(*) FROM expired_sessions) AS sessions_removed,
       (SELECT count(*) FROM expired_attempts) AS attempts_removed;
