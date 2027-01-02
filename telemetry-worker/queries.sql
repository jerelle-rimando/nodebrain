-- Saved questions for the anonymous statistics. From telemetry-worker/:
--   npx wrangler d1 execute nodebrain-telemetry --remote --file queries.sql
-- or one at a time with --command. What each event can say is listed in
-- src/statsSchema.ts. Rows and steps are ranges, so they can't be added up;
-- these count events. Weeks start on Monday. Every query limits `day` first:
-- it leads the table's key, and D1 bills rows read.

-- Returning installs by week, last 12 weeks: how many were active, and how
-- many of those had also been active in an earlier week.
WITH weeks AS (
  SELECT DISTINCT install_id, date(day, 'weekday 0', '-6 days') AS week_start
  FROM events
  WHERE day >= date('now', '-12 months') AND event = 'app_active'
),
firsts AS (SELECT install_id, MIN(week_start) AS first_week FROM weeks GROUP BY install_id)
SELECT w.week_start,
       COUNT(*)                        AS active_installs,
       SUM(w.week_start > f.first_week) AS returning_installs
FROM weeks w JOIN firsts f USING (install_id)
WHERE w.week_start >= date('now', '-84 days')
GROUP BY w.week_start
ORDER BY w.week_start;

-- Runs by week and how they ended, last 12 weeks (spreadsheet rows aside).
SELECT date(day, 'weekday 0', '-6 days') AS week_start,
       json_extract(properties, '$.kind')   AS kind,
       json_extract(properties, '$.result') AS result,
       COUNT(*)                   AS runs,
       COUNT(DISTINCT install_id) AS installs
FROM events
WHERE day >= date('now', '-84 days') AND event = 'run_finished'
GROUP BY week_start, kind, result
ORDER BY week_start, runs DESC;

-- Spreadsheets started by week and size, last 12 weeks.
SELECT date(day, 'weekday 0', '-6 days') AS week_start,
       json_extract(properties, '$.rows') AS size_in_rows,
       COUNT(*)                   AS spreadsheets,
       COUNT(DISTINCT install_id) AS installs
FROM events
WHERE day >= date('now', '-84 days') AND event = 'spreadsheet_started'
GROUP BY week_start, size_in_rows
ORDER BY week_start, spreadsheets DESC;

-- Spreadsheet results by week, last 12 weeks. One that was paused and resumed
-- counts once each time it ended; each covers only the rows since the last.
SELECT date(day, 'weekday 0', '-6 days') AS week_start,
       json_extract(properties, '$.result')        AS result,
       COUNT(*)                                    AS times,
       SUM(json_extract(properties, '$.failed') <> '0') AS with_failed_rows,
       SUM(json_extract(properties, '$.unsure') <> '0') AS with_unsure_rows
FROM events
WHERE day >= date('now', '-84 days') AND event = 'spreadsheet_ended'
GROUP BY week_start, result
ORDER BY week_start, times DESC;

-- Top failure reasons, last 30 days: single runs and spreadsheets.
SELECT json_extract(properties, '$.reason') AS reason,
       SUM(event = 'run_finished')          AS runs,
       SUM(event = 'spreadsheet_failures')  AS spreadsheets,
       COUNT(DISTINCT install_id)           AS installs
FROM events
WHERE day >= date('now', '-30 days')
  AND (event = 'spreadsheet_failures'
       OR (event = 'run_finished' AND json_extract(properties, '$.result') = 'failed'))
GROUP BY reason
ORDER BY runs + spreadsheets DESC;

-- Feature use, last 30 days: repair and Watch this run, how many times.
SELECT json_extract(properties, '$.feature') AS feature,
       COUNT(*)                   AS times,
       COUNT(DISTINCT install_id) AS installs
FROM events
WHERE day >= date('now', '-30 days') AND event = 'feature_used'
GROUP BY feature
ORDER BY times DESC;

-- Feature use, last 30 days: what recorded workflows contain.
SELECT json_extract(properties, '$.steps') AS steps,
       COUNT(*)                                                AS workflows,
       SUM(json_extract(properties, '$.uploads') = 'yes')        AS with_uploads,
       SUM(json_extract(properties, '$.optional_steps') = 'yes') AS with_optional_steps,
       SUM(json_extract(properties, '$.date_steps') = 'yes')     AS with_dates
FROM events
WHERE day >= date('now', '-30 days') AND event = 'workflow_recorded'
GROUP BY steps
ORDER BY workflows DESC;

-- Installs with AI turned on, last 30 days.
SELECT json_extract(properties, '$.ai_on') AS ai_on, COUNT(DISTINCT install_id) AS installs
FROM events
WHERE day >= date('now', '-30 days') AND event = 'app_active'
GROUP BY ai_on;
