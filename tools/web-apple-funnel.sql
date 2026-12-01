-- Web only, read-only. Output counts, never individual sessions or error text.
WITH web AS (
  SELECT event, anonymous_session,
    CASE
      WHEN event NOT LIKE '%\_failed' ESCAPE '\' THEN NULL
      WHEN json_extract(properties_json, '$.errorCategory') IN (
        'apple_authorization', 'apple_music_not_connected', 'apple_music_create'
      ) THEN json_extract(properties_json, '$.errorCategory')
      ELSE 'other_or_unspecified'
    END AS error_category
  FROM analytics_events
  WHERE observed_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-28 days')
    AND json_extract(properties_json, '$.host') = 'playlistxfer.com'
    AND event IN ('analysis_succeeded', 'transfer_create_started', 'apple_connect_started',
      'apple_connect_succeeded', 'apple_connect_failed', 'transfer_create_failed', 'transfer_create_succeeded')
)
SELECT event, error_category, COUNT(*) AS events, COUNT(DISTINCT anonymous_session) AS anonymous_browsers
FROM web
GROUP BY event, error_category
ORDER BY event, error_category;

-- Browser-level reach after the first observed analysis, not a join of individual attempts.
WITH web AS (
  SELECT event, anonymous_session, observed_at, json_extract(properties_json, '$.appleConnected') AS connected
  FROM analytics_events
  WHERE observed_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-28 days')
    AND json_extract(properties_json, '$.host') = 'playlistxfer.com'
    AND anonymous_session IS NOT NULL
    AND event IN ('analysis_succeeded', 'transfer_create_started', 'apple_connect_started',
      'apple_connect_succeeded', 'apple_connect_failed', 'transfer_create_succeeded')
),
cohort AS (
  SELECT anonymous_session, MIN(observed_at) AS first_analysis
  FROM web WHERE event = 'analysis_succeeded' GROUP BY anonymous_session
),
reach AS (
  SELECT cohort.anonymous_session,
    MAX(CASE WHEN web.event = 'transfer_create_started' THEN 1 ELSE 0 END) AS create_clicked,
    MAX(CASE WHEN web.event = 'transfer_create_started' AND web.connected = 1 THEN 1 ELSE 0 END) AS already_connected,
    MAX(CASE WHEN web.event = 'apple_connect_started' THEN 1 ELSE 0 END) AS apple_started,
    MAX(CASE WHEN web.event = 'apple_connect_succeeded' THEN 1 ELSE 0 END) AS apple_connected,
    MAX(CASE WHEN web.event = 'apple_connect_failed' THEN 1 ELSE 0 END) AS apple_failed,
    MAX(CASE WHEN web.event = 'transfer_create_succeeded' THEN 1 ELSE 0 END) AS created
  FROM cohort LEFT JOIN web ON web.anonymous_session = cohort.anonymous_session AND web.observed_at >= cohort.first_analysis
  GROUP BY cohort.anonymous_session
)
SELECT COUNT(*) AS analyzed_browsers,
  COUNT(CASE WHEN create_clicked = 0 THEN 1 END) AS no_create_click,
  COUNT(CASE WHEN create_clicked = 1 THEN 1 END) AS create_clicked,
  COUNT(CASE WHEN already_connected = 1 THEN 1 END) AS clicked_while_already_connected,
  COUNT(CASE WHEN apple_started = 1 THEN 1 END) AS apple_started,
  COUNT(CASE WHEN apple_connected = 1 THEN 1 END) AS apple_connected,
  COUNT(CASE WHEN apple_failed = 1 THEN 1 END) AS apple_failed,
  COUNT(CASE WHEN apple_started = 1 AND apple_connected = 0 AND apple_failed = 0 THEN 1 END) AS apple_no_recorded_outcome,
  COUNT(CASE WHEN created = 1 THEN 1 END) AS created
FROM reach;
