// chkRunToday(script, { env='prod', etlDateExpr='etl_curr_date', targetDbVar='TARGET_DB' })
// → returns a SQL scalar expression that yields 1 (run) or 0 (skip).
//
// Usage pattern in a SQLX model is shown below the module.
//
// Notes:
// - CONFIGS table is resolved as <project>.edw_config.CONFIGS where <project> is taken
//   from bash_rc[targetDbVar]. Example: sehaj-project-dt.edw_config.CONFIGS
// - Lookup table is <bash_rc[targetDbVar]>.CRDW_LOOKUP_DATE.

const bash = require("includes/bash_rc");

function projectFromDb(db) {
  const [project] = String(db).split(".");
  if (!project) throw new Error(`Invalid DB value: "${db}" (expected "<project>.<dataset>")`);
  return project;
}

function fqn(project, dataset, table) {
  return `\`${project}.${dataset}.${table}\``;
}

/**
 * Build a robust SQL snippet that fetches a cfg value for a given key.
 * It tries JSON array first (JSON_QUERY_ARRAY), then CSV via JSON_VALUE.
 */
function cfgArrayIntSql(configsFqn, script, env, key) {
  return `
    COALESCE(
      -- Prefer JSON array: $.KEY -> [..]
      (
        SELECT ARRAY_AGG(CAST(JSON_VALUE(x) AS INT64))
        FROM ${configsFqn}
        CROSS JOIN UNNEST(JSON_QUERY_ARRAY(cfg, '$.${key}')) AS x
        WHERE script = '${script}' AND (env = '${env}' OR env IS NULL)
        LIMIT 1
      ),
      -- Fallback: CSV string in $.KEY -> "1,2,3"
      (
        SELECT ARRAY(
          SELECT CAST(TRIM(s) AS INT64)
          FROM UNNEST(SPLIT(JSON_VALUE(cfg, '$.${key}'))) AS s
          WHERE TRIM(s) <> ''
        )
        FROM ${configsFqn}
        WHERE script = '${script}' AND (env = '${env}' OR env IS NULL)
        LIMIT 1
      )
    )
  `;
}

/** Read a boolean/flag (1/0) from cfg. Accepts number or string. */
function cfgFlagSql(configsFqn, script, env, key) {
  return `
    CAST(
      COALESCE(
        (
          SELECT CAST(JSON_VALUE(cfg, '$.${key}') AS INT64)
          FROM ${configsFqn}
          WHERE script='${script}' AND (env='${env}' OR env IS NULL)
          LIMIT 1
        ),
        (
          SELECT CAST(JSON_VALUE(x) AS INT64)
          FROM ${configsFqn},
               UNNEST(JSON_QUERY_ARRAY(cfg, '$.${key}')) x
          WHERE script='${script}' AND (env='${env}' OR env IS NULL)
          LIMIT 1
        ),
        0
      ) AS INT64
    )
  `;
}

/**
 * Main helper: returns SQL that evaluates to 1 (run) or 0 (skip)
 * etlDateExpr should be a SQL expression (variable or literal) that yields INT64 YYYYMMDD (e.g., 'etl_curr_date').
 */
function chkRunToday(script, opts = {}) {
  const env = opts.env ?? "prod";
  const targetDbVar = opts.targetDbVar ?? "TARGET_DB";
  const etlDateExpr = opts.etlDateExpr ?? "etl_curr_date";

  const targetDb = targetDbVar;
  if (!targetDb) throw new Error(`includes/bash_rc is missing ${targetDbVar}`);

  const project = projectFromDb(targetDb);
  const CONFIGS = fqn(project, "edw_config", "CONFIGS");
  const LOOKUP  = `\`${targetDb}.CRDW_LOOKUP_DATE\``;

  const dowArr   = cfgArrayIntSql(CONFIGS, script, env, "RUN_DAY_OF_WEEK");
  const dopArr   = cfgArrayIntSql(CONFIGS, script, env, "RUN_DAY_OF_PERIOD");
  const doyArr   = cfgArrayIntSql(CONFIGS, script, env, "RUN_DAY_OF_YEAR");
  const lastDop  = cfgFlagSql(CONFIGS, script, env, "RUN_LAST_DAY_OF_PERIOD");
  const lastDoy  = cfgFlagSql(CONFIGS, script, env, "RUN_LAST_DAY_OF_YEAR");

  // Returns a parenthesized scalar SELECT expression.
  return `
  (
    WITH params AS (
      SELECT CAST(${etlDateExpr} AS INT64) AS etl_curr_date
    ),
    d AS (
      SELECT
        etl_curr_date,
        -- BigQuery: 1=Sunday..7=Saturday → align with Bash logic (0..6)
        EXTRACT(DAYOFWEEK FROM PARSE_DATE('%Y%m%d', CAST(etl_curr_date AS STRING))) - 1 AS dow,
        (SELECT DOFP_ID FROM ${LOOKUP} WHERE DATE_ID = etl_curr_date) AS dofp_id,
        (SELECT DOFY_ID FROM ${LOOKUP} WHERE DATE_ID = etl_curr_date) AS dofy_id,
        (SELECT FP_ID   FROM ${LOOKUP} WHERE DATE_ID = etl_curr_date) AS fp_id,
        (SELECT FY_ID   FROM ${LOOKUP} WHERE DATE_ID = etl_curr_date) AS fy_id
      FROM params
    ),
    cfg AS (
      SELECT
        ${dowArr} AS dow_list,
        ${dopArr} AS dop_list,
        ${doyArr} AS doy_list,
        ${lastDop} AS flag_last_dop,
        ${lastDoy} AS flag_last_doy
    ),
    checks AS (
      SELECT
        -- 1) RUN_DAY_OF_WEEK: if today's DOW is listed
        IF((SELECT d.dow IN UNNEST(cfg.dow_list) FROM d, cfg ), 1, 0) AS c_dow,
        -- 2) RUN_DAY_OF_PERIOD: if DOFP_ID is listed
        IF((SELECT d.dofp_id IN UNNEST(cfg.dop_list) FROM d, cfg ), 1, 0) AS c_dop,
        -- 3) RUN_LAST_DAY_OF_PERIOD: if flag==1 and today is last date of FP
        IF((
            SELECT cfg.flag_last_dop = 1
               AND (SELECT etl_curr_date FROM d) =
                   (SELECT MAX(DATE_ID) FROM ${LOOKUP}
                    WHERE FP_ID = (SELECT fp_id FROM d))
          ), 1, 0) AS c_last_dop,
        -- 4) RUN_DAY_OF_YEAR: if DOFY_ID is listed
        IF((SELECT d.dofy_id IN UNNEST(cfg.doy_list) FROM d, cfg ), 1, 0) AS c_doy,
        -- 5) RUN_LAST_DAY_OF_YEAR: if flag==1 and today is last date of FY
        IF((
            SELECT cfg.flag_last_doy = 1
               AND (SELECT etl_curr_date FROM d) =
                   (SELECT MAX(DATE_ID) FROM ${LOOKUP}
                    WHERE FY_ID = (SELECT fy_id FROM d))
          ), 1, 0) AS c_last_doy
      FROM cfg
    )
    SELECT IF(
      (SELECT c_dow + c_dop + c_last_dop + c_doy + c_last_doy FROM checks) > 0,
      1, 0
    )
  )`;
}

module.exports = { chkRunToday };
