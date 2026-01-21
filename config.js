const bash_rc = require("./bash_rc.js");
const {yyyymmddhhmmss, yyyymmdd} = require("./utils.js");

function cfgRaw(config, field) {
  return `(
    SELECT JSON_VALUE(cfg, '$.${field}')
    FROM edw_config.CONFIGS
    where script = '${config}'
    LIMIT 1
  )`;
}

function mask(base_name) {
  return `(
    SELECT mask
    FROM edw_ops.test_mask
    where base = '${base_name}'
    LIMIT 1
  )`;
}

function getExportParams(table_name, targetFile, module_name) {
  if (!bash_rc?.GCSOutgoing) {
    throw new Error("getExportParams: bash_rc.GCSOutgoing (bucket name without gs://) is required");
  }
  const date = yyyymmddhhmmss();
  const target_file = cfgRaw(table_name, targetFile);
  const moduleName  = cfgRaw(table_name, module_name);
  const bucket      = bash_rc.GCSOutgoing;

  const gcsExportPath   = `/${date}/${moduleName}/${target_file}${date}*.csv`;
  const gcsFile         = `gs://${bucket}${gcsExportPath}`;

  return { gcsFile };
}

function getFwStartDateId() {
  return `
    SELECT BD.FW_START_DATE_ID
    FROM \`${bash_rc.TARGET_DB}.CRDW_LOOKUP_FW\` BD
    WHERE CAST(
            FORMAT_DATE('%Y%m%d',
              DATE_SUB(PARSE_DATE('%Y%m%d', '${bash_rc.ETL_CURR_DATE}'), INTERVAL 21 DAY)
            ) AS INT64
          )
          BETWEEN FW_START_DATE_ID AND FW_END_DATE_ID
    LIMIT 1
  `;
}

function chk_duplicates(db, table, columns) {
  return `
    DECLARE _dup_cnt INT64;

    SET _dup_cnt = (
      SELECT COUNT(*) FROM (
        SELECT ${columns}, COUNT(*)
        FROM ${db}.${table}
        GROUP BY ${columns}
        HAVING COUNT(*) > 1
      )
    );
  `;
}

function dynamicColumnList(dataset, table ) {
  const dataset_id = bash_rc[dataset];
  return `
  (
    SELECT STRING_AGG(CONCAT(column_name, ' ', data_type) ORDER BY ordinal_position)
    FROM \`${dataset_id}.INFORMATION_SCHEMA.COLUMNS\`
    WHERE table_name = '${table}'
  )
  `;
}

function get_country_codes(){
    return `
    SELECT CONCAT("'", REPLACE(JSON_VALUE(cfg, '$.RSL_COUNTRIES'), ",", "','"), "'") AS rsl_countries
FROM edw_config.CONFIGS
WHERE script = 'rsl_globals'
LIMIT 1
`;
}

function fm_loaded_timestamp(application){
  return `
    MERGE INTO \`${bash_rc.TARGET_DB}.FM_LOADED_TIMESTAMP\` AS T0
    USING (
      SELECT '${application}' AS APPLICATION
    ) AS T1
    ON T0.APPLICATION = T1.APPLICATION
    WHEN MATCHED THEN
      UPDATE SET T0.LOADED_TIMESTAMP = 
        PARSE_TIMESTAMP('%m/%d/%Y %H:%M', FORMAT_TIMESTAMP('%m/%d/%Y %H:%M', CURRENT_TIMESTAMP(), 'America/New_York'))
    WHEN NOT MATCHED THEN
      INSERT (APPLICATION, LOADED_TIMESTAMP)
      VALUES ('${application}', 
        PARSE_TIMESTAMP('%m/%d/%Y %H:%M', FORMAT_TIMESTAMP('%m/%d/%Y %H:%M', CURRENT_TIMESTAMP(), 'America/New_York'))
      )
  `;
}

function dumpTable({
  database,
  extractTable,
  delim = ",",
  orderBy = "1=1",
}) {
  if (!database) {
    throw new Error("dumpTable: 'database' is required");
  }
  if (!extractTable) {
    throw new Error("dumpTable: 'extractTable' is required");
  }

  const extDate = yyyymmdd();
  const gcsUri = `gs://${bash_rc.GCSOutgoing}/${extDate}/${extractTable}/*.csv`;

  return `
-- dumpTable(${database}, ${extractTable})

DECLARE row_count INT64;
DECLARE chk_dump_if_empty STRING;

-- 1) Check if table or view exists
DECLARE table_exists BOOL DEFAULT EXISTS (
  SELECT 1
  FROM \`${database}.INFORMATION_SCHEMA.TABLES\`
  WHERE UPPER(table_name) = UPPER('${extractTable}')
);

DECLARE view_exists BOOL DEFAULT EXISTS (
  SELECT 1
  FROM \`${database}.INFORMATION_SCHEMA.VIEWS\`
  WHERE UPPER(table_name) = UPPER('${extractTable}')
);

IF NOT table_exists AND NOT view_exists THEN
  -- Legacy behavior: send_notification + exit 0
  -- In Dataform we fail the operation with a clear message.
  RAISE USING MESSAGE = FORMAT(
    'Table or View Does Not Exist: %s in DB: %s',
    '${extractTable}', '${database}'
  );
END IF;

-- 2) Row count check (equivalent to: count=$(SELECT COUNT(*)) ... chk_dump_if_empty)
SET row_count = (
  SELECT COUNT(*)
  FROM \`${database}.${extractTable}\`
);

SET chk_dump_if_empty = (
    SELECT JSON_VALUE(cfg, '$.DUMP_IF_EMPTY')
    FROM edw_config.CONFIGS
    where UPPER(script) = UPPER('${extractTable}'
    LIMIT 1
)

IF row_count = 0 AND chk_dump_if_empty = "FALSE" THEN
  -- Legacy: send_notification + exit 0 when chk_dump_if_empty returns 'FALSE'
  -- Here we just skip EXPORT DATA and end the script.
  RAISE USING MESSAGE = FORMAT(
    'No data to be extracted for Table: %s in DB: %s',
    '${extractTable}', '${database}'
  );
ELSE
  -- 3) EXPORT DATA to GCS
  EXPORT DATA OPTIONS(
    uri='${gcsUri}',
    format='CSV',
    overwrite=TRUE,
    header=TRUE,
    field_delimiter='${delim}'
  )
  AS
  SELECT *
  FROM \`${database}.${extractTable}\`; 
END IF;
`;
}

function check_fd_jrnl_imp_rejects() {
    return `
    DROP TABLE IF EXISTS ${bash_rc.RSL_STAGING_DB}.TMP_RSL_FD_REJECT_FACT_JRNL_IMP 
 ; 

 CREATE TABLE ${bash_rc.RSL_STAGING_DB}.TMP_RSL_FD_REJECT_FACT_JRNL_IMP AS 
 SELECT 
 * 
 FROM 
 ${bash_rc.RSL_STAGING_DB}.RSL_FD_REJECT_FACT_JRNL_IMP 
 WHERE 
 FALSE 
 ; 

 INSERT INTO ${bash_rc.RSL_STAGING_DB}.TMP_RSL_FD_REJECT_FACT_JRNL_IMP 
 ( 
 BATCH_ID , 
 SOURCE_SYSTEM , 
 FP_END_DATE_ID , 
 LOCN_TYPE , 
 LOCN_ID , 
 SRC_DEPT_ID , 
 INV_TXN_TYPE_ID , 
 REASON_CODE , 
 RETAIL , 
 COST , 
 REASON 
 ) 
 SELECT 
 T1.BATCH_ID , 
 T1.SOURCE_SYSTEM , 
 T1.FP_END_DATE_ID , 
 T1.LOCN_TYPE , 
 T1.LOCN_ID , 
 T1.SRC_DEPT_ID , 
 T1.INV_TXN_TYPE_ID , 
 T1.REASON_CODE , 
 T1.RETAIL , 
 T1.COST , 
 CASE 
 WHEN T2.LOCN_ID IS NULL THEN 'FK violation: LOCN_ID =' || T1.LOCN_ID || ' MATCHES NO ROWS IN ${bash_rc.RSL_STAGING_DB}.RSL_FD_LOOKUP_LOCN' 
 WHEN T3.SRC_DEPT_ID IS NULL THEN 'FK violation: SRC_DEPT_ID =' || T1.SRC_DEPT_ID || ' matches no rows in RSL_FD_LOOKUP_DEPT' 
 WHEN T4.DATE_ID IS NULL THEN 'FK violation: FP_END_DATE_ID =' || T1.FP_END_DATE_ID || ' matches no rows in RSL_LOOKUP_DATE' 
 END AS REASON 
 FROM 
 ${bash_rc.RSL_DB}.RSL_FD_FACT_JRNL_IMP T1 
 LEFT OUTER JOIN 
 ${bash_rc.RSL_DB}.RSL_FD_LOOKUP_LOCN T2 
 ON 
 T2.LOCN_ID=T1.LOCN_ID 
 LEFT OUTER JOIN 
 ${bash_rc.RSL_DB}.RSL_FD_LOOKUP_DEPT T3 
 ON 
 T3.SRC_DEPT_ID=T1.SRC_DEPT_ID 
 LEFT OUTER JOIN 
 ${bash_rc.RSL_DB}.RSL_LOOKUP_DATE T4 
 ON 
 T4.DATE_ID=T1.FP_END_DATE_ID 
 WHERE 
 T2.LOCN_ID IS NULL 
 OR 
 T3.SRC_DEPT_ID IS NULL 
 OR 
 T4.DATE_ID IS NULL 
 ; 

 DROP TABLE IF EXISTS  ${bash_rc.RSL_STAGING_DB}.RSL_FD_REJECT_FACT_JRNL_IMP 
 ; 

 CREATE TABLE  ${bash_rc.RSL_STAGING_DB}.RSL_FD_REJECT_FACT_JRNL_IMP AS SELECT * FROM ${bash_rc.RSL_STAGING_DB}.TMP_RSL_FD_REJECT_FACT_JRNL_IMP ;

DROP TABLE IF EXISTS ${bash_rc.RSL_STAGING_DB}.TMP_RSL_FD_REJECT_FACT_JRNL_IMP ;
    `
}

module.exports = { cfgRaw, mask, getExportParams, getFwStartDateId, dynamicColumnList, get_country_codes, fm_loaded_timestamp, dumpTable, check_fd_jrnl_imp_rejects, chk_duplicates };
