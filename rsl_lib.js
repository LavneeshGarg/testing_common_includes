const {
  STAGING_DB,
  RSL_DB,
  RSL_STAGING_DB,
  HUB_DB,
  HUB_STAGING_DB
} = require("includes/bash_rc.js");

const {
  invaud_fields,
  fd_invaud_fields,
  hub_stage_fields,
  current_hub_consumer_name,
  early_hub_consumer_name,
  early_hub_feed_name,
  COUNTRY_CODES_IN,
  countryCodesInSql
} = require("includes/rsl_const.js");

// Helper: fully-qualified table name with BigQuery backticks.
function fqn(db, table) {
  if (!db || !table) {
    throw new Error(`fqn: missing db or table (db="${db}", table="${table}")`);
  }
  return `\`${String(db).replace(/`/g, "")}.${String(table).replace(/`/g, "")}\``;
}

function getRslTypeFlag(rslType) {
  return rslType === "RSL" ? "Y" : "N";
}

function getCountryCodesSql() {
  // If COUNTRY_CODES_IN already contains quotes, we just use it.
  const inList = countryCodesInSql();
  return inList;
}

function transactionFilterSql({ txnTypeFilterTag, dateFilterTag, fpEndDateId }) {
  const txnTag = (txnTypeFilterTag || "all").toLowerCase();
  const dateTag = (dateFilterTag || "all").toLowerCase();

  if (dateTag !== "all" && (fpEndDateId === undefined || fpEndDateId === null)) {
    throw new Error(
      "transactionFilterSql: fpEndDateId is required when dateFilterTag is not 'all'."
    );
  }

  let fpEndExpr = null;
  if (fpEndDateId !== undefined && fpEndDateId !== null) {
    fpEndExpr = String(fpEndDateId);
  }

  let filterSql = "";

  // Date filter
  if (dateTag === "early") {
    filterSql = `itrdat > ${fpEndExpr}`;
  } else if (dateTag === "current") {
    // 'current' implies current AND late in original library.
    filterSql = `itrdat <= ${fpEndExpr}`;
  } else if (dateTag === "all") {
    filterSql = "1 = 1";
  }

  // Transaction type filter (RSL / MMS vs all)
  if (txnTag !== "all") {
    const rslTypeFlag = getRslTypeFlag(txnTypeFilterTag);
    filterSql = `${filterSql} AND itrtyp IN (
      SELECT
        inv_txn_type_id
      FROM
        ${fqn(RSL_DB, "RSL_LOOKUP_TRANS_TYPE")}
      WHERE
        rsl_type = '${rslTypeFlag}'
    )`;
  }

  return filterSql;
}

function copyStageDataSql({ sourceTable, targetTable, fieldList }) {
  if (!sourceTable || !targetTable) {
    throw new Error("copyStageDataSql: sourceTable and targetTable are required.");
  }

  const fields =
    fieldList && fieldList.trim() ? fieldList : hub_stage_fields;

  return `
    TRUNCATE TABLE ${fqn(RSL_STAGING_DB, targetTable)};

    INSERT INTO ${fqn(RSL_STAGING_DB, targetTable)} (
      ${fields}
    )
    SELECT
      ${fields}
    FROM
      ${fqn(RSL_STAGING_DB, sourceTable)};
  `;
}

function truncateStagingTablesSql() {
  return `
    TRUNCATE TABLE ${fqn(RSL_STAGING_DB, "RSL_STAGE_INV_JRNL_1")};
    TRUNCATE TABLE ${fqn(RSL_STAGING_DB, "RSL_STAGE_INV_JRNL_2")};
  `;
}

function recycleTransactionsSql({
  whereClauseSql,
  invaudFields,
  hubStagingDb
}) {
  if (!hubStagingDb) {
    throw new Error("recycleTransactionsSql: hubStagingDb is required (e.g. 'proj.HUB_STAGE').");
  }
  if (!whereClauseSql || !whereClauseSql.trim()) {
    throw new Error("recycleTransactionsSql: whereClauseSql is required.");
  }

  const invFields =
    invaudFields && invaudFields.trim() ? invaudFields : invaud_fields;

  return `
    INSERT INTO ${fqn(hubStagingDb, "HUB_STAGE_FACT_INV_JRNL_EARLY")} (
      ORIG_BATCH_ID,
      ${invFields}
    )
    SELECT
      BATCH_ID,
      ${invFields}
    FROM
      ${fqn(RSL_STAGING_DB, "TMP_RSL_STAGE_INV_JRNL")} AS T1
    LEFT JOIN ${fqn(RSL_DB, "RSL_LOOKUP_LOCN")} AS T2
      ON T2.LOCN_ID = T1.ITRLOC
    WHERE
      ${whereClauseSql};
  `;
}

function stageTransactionsSql({
  txnTypeFilterTag,
  dateFilterTag,
  fpEndDateId,
  invaudFields,
  useBatchAsOrigBatch,
  whereClauseSql
}) {
  let whereSql = null;

  if (whereClauseSql && whereClauseSql.trim()) {
    whereSql = whereClauseSql.trim();
  } else {
    whereSql = transactionFilterSql({
      txnTypeFilterTag,
      dateFilterTag,
      fpEndDateId
    });
  }

  const invFields =
    invaudFields && invaudFields.trim() ? invaudFields : invaud_fields;

  const origBatchExpr = useBatchAsOrigBatch ? "BATCH_ID" : "ORIG_BATCH_ID";

  const countryInList = getCountryCodesSql(); // e.g. "'US','CA'"

  return `
    INSERT INTO ${fqn(RSL_STAGING_DB, "RSL_STAGE_INV_JRNL_1")} (
      BATCH_ID,
      ORIG_BATCH_ID,
      ${invFields}
    )
    SELECT
      BATCH_ID,
      ${origBatchExpr},
      ${invFields}
    FROM
      ${fqn(RSL_STAGING_DB, "TMP_RSL_STAGE_INV_JRNL")} AS T1
    LEFT JOIN ${fqn(RSL_DB, "RSL_LOOKUP_LOCN")} AS T2
      ON T2.LOCN_ID = T1.ITRLOC
    WHERE
      IFNULL(T2.CNTRY_CODE, '') IN ('', ${countryInList})
      AND (${whereSql});
  `;
}

function notifyHubSql({ hubStagingDb }) {
  if (!hubStagingDb) {
    throw new Error("notifyHubSql: hubStagingDb is required (e.g. 'proj.HUB_STAGE').");
  }

  return `
    BEGIN
      DECLARE hub_stage_early_row_count INT64;

      SET hub_stage_early_row_count = (
        SELECT COUNT(*)
        FROM ${fqn(hubStagingDb, "HUB_STAGE_FACT_INV_JRNL_EARLY")}
      );

      IF hub_stage_early_row_count > 0 THEN
        -- TODO: original bash also called:
        --   hub_get_batch_id('${early_hub_feed_name}')
        --   hub_notify_load(...)
        TRUNCATE TABLE ${fqn(hubStagingDb, "HUB_STAGE_FACT_INV_JRNL_EARLY")};
      END IF;
    END;
  `;
}

function getJrnlDataSql({ consumerName, acceptMmsTrans }) {
  return `
    -- getJrnlDataSql placeholder
    -- Original behavior:
    --   hub_get_data RSL ${consumerName} ${RSL_STAGING_DB} tmp_rsl_stage_inv_jrnl
    --   then recycle_transactions / stage_transactions / notify_hub
    -- Implement orchestration in Composer / Cloud Run.
    -- accept_mms_trans = ${acceptMmsTrans}
  `;
}

function loadDimensionsSql() {
  return `
    -- loadDimensionsSql placeholder
    -- Original behavior:
    --   IF RSL_BYPASS_DIM_LOAD != 'true' THEN
    --     run rsl_load_dims.sh
    --   END IF;
    -- Implement via stored procedure or Composer / Cloud Run step.
  `;
}

function addPeriodSql({ fpId, lastOpCode }) {
  if (fpId == null) {
    throw new Error("addPeriodSql: fpId is required.");
  }

  return `
    -- add_period(fp_id=${fpId}, last_op_code='${lastOpCode}')
    BEGIN
      IF '${lastOpCode}' = '1' THEN
        -- CALL \`${RSL_DB}.SP_LOAD_RSL_FACT_TXN\`(${fpId});
      END IF;

      -- CALL \`${RSL_DB}.SP_UPDATE_RSL_LEDGER\`(${fpId});
      -- CALL \`${RSL_DB}.SP_UPDATE_RSL_INVENTORY\`(${fpId});
      -- CALL \`${RSL_DB}.SP_UPDATE_RSL_BOBJ\`(${fpId});
    END;
  `;
}

function deletePeriodSql({ fpId }) {
  if (fpId == null) {
    throw new Error("deletePeriodSql: fpId is required.");
  }

  return `
    DELETE FROM ${fqn(RSL_DB, "RSL_FACT_COST_COMP")}
    WHERE FP_ID = ${fpId};

    DELETE FROM ${fqn(RSL_DB, "RSL_FACT_LEDGER")}
    WHERE FP_ID = ${fpId};

    DELETE FROM ${fqn(RSL_DB, "RSL_FACT_LEDGER_BOBJ")}
    WHERE FP_ID = ${fpId};

    DELETE FROM ${fqn(RSL_DB, "RSL_FACT_INV")}
    WHERE FP_ID = ${fpId};
  `;
}

function validateOp3FactsSql({ fpId }) {
  if (fpId == null) {
    throw new Error("validateOp3FactsSql: fpId is required.");
  }

  return `
    SELECT
      -- Stage 1 totals
      (SELECT SUM(ITRRET)
         FROM ${fqn(RSL_STAGING_DB, "RSL_STAGE_INV_JRNL_1")}
      ) AS stage1_total,
      (SELECT SUM(ITRRET)
         FROM ${fqn(RSL_STAGING_DB, "RSL_STAGE_INV_JRNL_1")}
        WHERE ITRTYP IN (
          SELECT DISTINCT INV_TXN_TYPE_ID
          FROM ${fqn(RSL_DB, "RSL_XREF_GL_ACCT_MAP")}
        )
      ) AS stage1_mapped_total,
      (SELECT SUM(ITRRET)
         FROM ${fqn(RSL_STAGING_DB, "RSL_STAGE_INV_JRNL_1")}
        WHERE ITRTYP NOT IN (
          SELECT DISTINCT INV_TXN_TYPE_ID
          FROM ${fqn(RSL_DB, "RSL_XREF_GL_ACCT_MAP")}
        )
      ) AS stage1_unmapped_total,

      -- GL match totals
      (SELECT IFNULL(SUM(RETAIL), 0)
         FROM ${fqn(RSL_DB, "TMP_RSL_FACT_TXN_MATCH")}
      ) AS tmp_fact_txn_match_total,
      (SELECT SUM(
         (CASE WHEN T1.FACT_TYPE = 'R' THEN T0.ITRRET ELSE 0 END) * T1.MULT_FACTOR
       )
       FROM ${fqn(RSL_STAGING_DB, "RSL_STAGE_INV_JRNL_1")} AS T0
       INNER JOIN ${fqn(RSL_DB, "RSL_XREF_GL_ACCT_MAP")} AS T1
         ON T0.ITRLOC = T1.LOCN_ID
        AND T0.ITRTYP = T1.INV_TXN_TYPE_ID
        AND IFNULL(T0.ISTYPE, '') = IFNULL(T1.SKU_TYPE, '')
        AND IFNULL(T0.CSRSTP, '') = IFNULL(T1.REASON_TYPE, '')
        AND IFNULL(T0.CSDRSN, '') = IFNULL(T1.REASON_CODE, '')
      ) AS match_baseline,

      -- Default bucket
      (SELECT IFNULL(SUM(RETAIL), 0)
         FROM ${fqn(RSL_DB, "TMP_RSL_FACT_TXN_DEFAULT")}
      ) AS tmp_fact_txn_default_total,

      -- Fact + ledger totals packed as strings
      (SELECT CONCAT(
          CAST(SUM(RETAIL)      AS STRING), '|',
          CAST(SUM(BOOK_COST)   AS STRING), '|',
          CAST(SUM(ENTITY_COST) AS STRING)
        )
       FROM ${fqn(RSL_DB, "RSL_FACT_TXN")}
       WHERE FP_ID = ${fpId}
      ) AS rsl_fact_txn_rbe,
      (SELECT CONCAT(
          CAST(SUM(RETAIL)      AS STRING), '|',
          CAST(SUM(BOOK_COST)   AS STRING), '|',
          CAST(SUM(ENTITY_COST) AS STRING)
        )
       FROM ${fqn(RSL_DB, "RSL_FACT_LEDGER")}
       WHERE FP_ID = ${fpId}
      ) AS rsl_fact_ledger_rbe;
  `;
}

function rejectInvalidTxnsSql({ hubStageFields, minDate }) {
  if (!minDate) {
    throw new Error("rejectInvalidTxnsSql: minDate (e.g. '20180101') is required.");
  }

  let fields =
    hubStageFields && hubStageFields.trim()
      ? hubStageFields
      : hub_stage_fields;

  fields = fields.replace("batch_id", "@@");
  fields = fields.replace("inumbr", "@@@");
  fields = fields.replace("@@@", "batch_id");
  fields = fields.replace("@@", "inumbr");

  const minDateLiteral = String(minDate);

  return `
    -- Drop and recreate TMP_RSL_REJECT_INV_JRNL
    DROP TABLE IF EXISTS ${fqn(STAGING_DB, "TMP_RSL_REJECT_INV_JRNL")};

    CREATE TABLE ${fqn(STAGING_DB, "TMP_RSL_REJECT_INV_JRNL")}
    CLUSTER BY ITRLOC, INUMBR AS
    SELECT *
    FROM ${fqn(STAGING_DB, "RSL_REJECT_INV_JRNL")}
    WHERE FALSE;

    -- Insert invalid rows into TMP_RSL_REJECT_INV_JRNL
    INSERT INTO ${fqn(STAGING_DB, "TMP_RSL_REJECT_INV_JRNL")} (
      ${fields},
      REASON,
      ORIG_ROWID
    )
    SELECT
      ${fields},
      CASE
        WHEN TDAT.DATE_ID IS NULL THEN
          CONCAT('FK violation: itrdat=', CAST(TFCT.ITRDAT AS STRING))
        WHEN TLOC.LOCN_ID IS NULL THEN
          CONCAT('FK violation: itrloc=', CAST(TFCT.ITRLOC AS STRING))
        WHEN (TPRD.PROD_ID IS NULL AND TFCT.INUMBR IS NOT NULL) THEN
          CONCAT('FK violation: inumbr=', CAST(TFCT.INUMBR AS STRING))
        WHEN TTYP.RSL_TYPE = 'Y' AND TDTYP.MERCH_TYPE = 'D' THEN
          'Dump SKU in RSL transaction'
        WHEN TFCT.ITRDAT < ${minDateLiteral} THEN
          'Transaction too old'
        ELSE
          NULL
      END AS REASON,
      CAST(
        FARM_FINGERPRINT(
          CONCAT(
            CAST(TFCT.BATCH_ID        AS STRING),
            CAST(TFCT.ORIG_BATCH_ID   AS STRING),
            CAST(TFCT.ITRDAT          AS STRING),
            CAST(TFCT.ITRLOC          AS STRING),
            CAST(TFCT.INUMBR          AS STRING),
            CAST(TFCT.ITRTYP          AS STRING)
          )
        ) AS STRING
      ) AS ORIG_ROWID
    FROM
      ${fqn(RSL_STAGING_DB, "RSL_STAGE_INV_JRNL_1")} AS TFCT
    LEFT JOIN ${fqn(RSL_DB, "RSL_LOOKUP_DATE")} AS TDAT
      ON TFCT.ITRDAT = TDAT.DATE_ID
    LEFT JOIN ${fqn(RSL_DB, "RSL_LOOKUP_LOCN")} AS TLOC
      ON TFCT.ITRLOC = TLOC.LOCN_ID
    LEFT JOIN ${fqn(RSL_DB, "RSL_LOOKUP_TRANS_TYPE")} AS TTYP
      ON TFCT.ITRTYP = TTYP.INV_TXN_TYPE_ID
    LEFT JOIN ${fqn(RSL_DB, "RSL_LOOKUP_PROD")} AS TPRD
      ON TFCT.INUMBR = TPRD.PROD_ID
    LEFT JOIN ${fqn(RSL_DB, "RSL_XREF_DEPT_TYPE")} AS TDTYP
      ON TPRD.SRC_DEPT_ID = TDTYP.SRC_DEPT_ID
    WHERE
      TFCT.ITRTYP <> 72
      AND (
        (
          TFCT.INUMBR IS NOT NULL
          AND TPRD.PROD_ID IS NULL
        )
        OR TDAT.DATE_ID IS NULL
        OR TLOC.LOCN_ID IS NULL
        OR TFCT.ITRDAT < ${minDateLiteral}
        OR (
          TTYP.RSL_TYPE = 'Y'
          AND TDTYP.MERCH_TYPE = 'D'
        )
      );

    -- Delete matching rows from RSL_STAGE_INV_JRNL_1
    DELETE FROM ${fqn(RSL_STAGING_DB, "RSL_STAGE_INV_JRNL_1")}
    WHERE
      CONCAT(
        IFNULL(CAST(BATCH_ID          AS STRING), ''),
        IFNULL(CAST(ORIG_BATCH_ID     AS STRING), ''),
        IFNULL(CAST(ITRDAT            AS STRING), ''),
        IFNULL(CAST(ITRLOC            AS STRING), ''),
        IFNULL(CAST(INUMBR            AS STRING), ''),
        IFNULL(CAST(ITRTYP            AS STRING), ''),
        IFNULL(CAST(ITRQTY            AS STRING), ''),
        IFNULL(CAST(ITRRET            AS STRING), ''),
        IFNULL(CAST(ITRCST            AS STRING), ''),
        IFNULL(CAST(ITRREG            AS STRING), ''),
        IFNULL(CAST(ITRPOS            AS STRING), ''),
        IFNULL(CAST(ITREVT            AS STRING), ''),
        IFNULL(CAST(ITRPRE            AS STRING), ''),
        IFNULL(CAST(ITRACF            AS STRING), ''),
        IFNULL(CAST(IDEPT             AS STRING), ''),
        IFNULL(CAST(ISDEPT            AS STRING), ''),
        IFNULL(CAST(ICLAS             AS STRING), ''),
        IFNULL(CAST(ISCLAS            AS STRING), ''),
        IFNULL(CAST(ITRPOV            AS STRING), ''),
        IFNULL(CAST(ITRSEA            AS STRING), ''),
        IFNULL(CAST(ITRSET            AS STRING), ''),
        IFNULL(CAST(ISTYPE            AS STRING), ''),
        IFNULL(CAST(ITTID             AS STRING), ''),
        IFNULL(CAST(ITRREF            AS STRING), ''),
        IFNULL(CAST(PGMNAM            AS STRING), ''),
        IFNULL(CAST(LGUSER            AS STRING), ''),
        IFNULL(CAST(CSCSH             AS STRING), ''),
        IFNULL(CAST(CSRSTP            AS STRING), ''),
        IFNULL(CAST(CSDRSN            AS STRING), ''),
        IFNULL(CAST(ITPDTE            AS STRING), ''),
        IFNULL(CAST(ITRSDT            AS STRING), ''),
        IFNULL(CAST(ITRSTM            AS STRING), ''),
        IFNULL(CAST(ITRDSC            AS STRING), ''),
        IFNULL(CAST(ITOHNO            AS STRING), ''),
        IFNULL(CAST(XFR_FROM_LOCN_ID  AS STRING), ''),
        IFNULL(CAST(XFR_BATCH         AS STRING), ''),
        IFNULL(CAST(XFR_SOURCE        AS STRING), ''),
        IFNULL(CAST(OP_ORDER_NBR      AS STRING), '')
      ) IN (
        SELECT
          CONCAT(
            IFNULL(CAST(BATCH_ID          AS STRING), ''),
            IFNULL(CAST(ORIG_BATCH_ID     AS STRING), ''),
            IFNULL(CAST(ITRDAT            AS STRING), ''),
            IFNULL(CAST(ITRLOC            AS STRING), ''),
            IFNULL(CAST(INUMBR            AS STRING), ''),
            IFNULL(CAST(ITRTYP            AS STRING), ''),
            IFNULL(CAST(ITRQTY            AS STRING), ''),
            IFNULL(CAST(ITRRET            AS STRING), ''),
            IFNULL(CAST(ITRCST            AS STRING), ''),
            IFNULL(CAST(ITRREG            AS STRING), ''),
            IFNULL(CAST(ITRPOS            AS STRING), ''),
            IFNULL(CAST(ITREVT            AS STRING), ''),
            IFNULL(CAST(ITRPRE            AS STRING), ''),
            IFNULL(CAST(ITRACF            AS STRING), ''),
            IFNULL(CAST(IDEPT             AS STRING), ''),
            IFNULL(CAST(ISDEPT            AS STRING), ''),
            IFNULL(CAST(ICLAS             AS STRING), ''),
            IFNULL(CAST(ISCLAS            AS STRING), ''),
            IFNULL(CAST(ITRPOV            AS STRING), ''),
            IFNULL(CAST(ITRSEA            AS STRING), ''),
            IFNULL(CAST(ITRSET            AS STRING), ''),
            IFNULL(CAST(ISTYPE            AS STRING), ''),
            IFNULL(CAST(ITTID             AS STRING), ''),
            IFNULL(CAST(ITRREF            AS STRING), ''),
            IFNULL(CAST(PGMNAM            AS STRING), ''),
            IFNULL(CAST(LGUSER            AS STRING), ''),
            IFNULL(CAST(CSCSH             AS STRING), ''),
            IFNULL(CAST(CSRSTP            AS STRING), ''),
            IFNULL(CAST(CSDRSN            AS STRING), ''),
            IFNULL(CAST(ITPDTE            AS STRING), ''),
            IFNULL(CAST(ITRSDT            AS STRING), ''),
            IFNULL(CAST(ITRSTM            AS STRING), ''),
            IFNULL(CAST(ITRDSC            AS STRING), ''),
            IFNULL(CAST(ITOHNO            AS STRING), ''),
            IFNULL(CAST(XFR_FROM_LOCN_ID  AS STRING), ''),
            IFNULL(CAST(XFR_BATCH         AS STRING), ''),
            IFNULL(CAST(XFR_SOURCE        AS STRING), ''),
            IFNULL(CAST(OP_ORDER_NBR      AS STRING), '')
          )
        FROM ${fqn(STAGING_DB, "TMP_RSL_REJECT_INV_JRNL")}
      );

    -- Archive rejected rows into RSL_REJECT_INV_JRNL and expose a view in RSL_STAGING_DB
    INSERT INTO ${fqn(STAGING_DB, "RSL_REJECT_INV_JRNL")}
    SELECT *
    FROM ${fqn(STAGING_DB, "TMP_RSL_REJECT_INV_JRNL")};

    CREATE OR REPLACE VIEW ${fqn(RSL_STAGING_DB, "RSL_REJECT_INV_JRNL_VIEW")} AS
    SELECT *
    FROM ${fqn(STAGING_DB, "RSL_REJECT_INV_JRNL")};
  `;
}

function runEventsSql({
  fpId,
  opCode,
  hubStagingDb,
  minDate,
  whereClauseEarly,
  whereClauseCurrent,
  useBatchAsOrigBatch
}) {
  if (fpId == null) {
    throw new Error("runEventsSql: fpId is required.");
  }
  if (!opCode) {
    throw new Error("runEventsSql: opCode is required (e.g. '1'..'5').");
  }

  // Build optional segments using existing helpers
  let earlySegment = "";
  if (hubStagingDb && whereClauseEarly && whereClauseEarly.trim()) {
    earlySegment = recycleTransactionsSql({
      whereClauseSql: whereClauseEarly,
      invaudFields: null,
      hubStagingDb
    });
  }

  let stageSegment = "";
  if (whereClauseCurrent && whereClauseCurrent.trim()) {
    stageSegment = stageTransactionsSql({
      // We treat whereClauseCurrent as explicit predicate; other tags ignored.
      txnTypeFilterTag: "all",
      dateFilterTag: "all",
      fpEndDateId: null,
      invaudFields: null,
      useBatchAsOrigBatch: !!useBatchAsOrigBatch,
      whereClauseSql: whereClauseCurrent
    });
  }

  let rejectSegment = "";
  if (minDate) {
    rejectSegment = rejectInvalidTxnsSql({
      hubStageFields: null,
      minDate
    });
  }

  return `
    -- runEventsSql driver for fp_id=${fpId}, op_code='${opCode}'
    -- This script is intended to be called for a *single* event.
    BEGIN
      IF '${opCode}' = '1' THEN
        -- OP 1: Load dimensions + truncate staging tables
        ${loadDimensionsSql()}
        ${truncateStagingTablesSql()}

      ELSEIF '${opCode}' = '2' THEN
        -- OP 2: Inbound journal processing:
        --   * recycle early transactions into HUB_STAGE_FACT_INV_JRNL_EARLY
        --   * stage current transactions into RSL_STAGE_INV_JRNL_1
        --   * reject invalid transactions
        --   * then load RSL_STAGE_FACT_TXN (external proc/step)

        ${earlySegment}

        ${stageSegment}

        ${rejectSegment}

        -- TODO: wire this to your load_rsl_stage_fact_txn implementation:
        -- CALL \`${RSL_STAGING_DB}.SP_LOAD_RSL_STAGE_FACT_TXN\`(${fpId});

      ELSEIF '${opCode}' = '3' THEN
        -- OP 3: Load RSL_FACT_TXN (facts) from stage
        -- TODO: CALL \`${RSL_DB}.SP_LOAD_RSL_FACT_TXN\`(${fpId});

      ELSEIF '${opCode}' = '4' THEN
        -- OP 4: Run auto extracts (rsl_run_auto_extracts.sh equivalent)
        -- TODO: CALL \`${RSL_DB}.SP_RSL_RUN_AUTO_EXTRACTS\`(${fpId});

      ELSEIF '${opCode}' = '5' THEN
        -- OP 5: Net inventory change extract (rsl_ext_net_inv_chg.sh)
        -- TODO: CALL \`${RSL_DB}.SP_RSL_EXT_NET_INV_CHG\`(${fpId});

      ELSE
        -- Unknown op_code; no-op by design.
      END IF;
    END;
  `;
}

function putFdJrnlDataSql({ hubStagingDb, fpUpId, fdLocnTradeType }) {
  if (!hubStagingDb) {
    throw new Error("putFdJrnlDataSql: hubStagingDb is required (e.g. 'proj.HUB_STAGE').");
  }
  if (fpUpId == null) {
    throw new Error("putFdJrnlDataSql: fpUpId is required (RSL_FPUP / FP_ID).");
  }
  if (!fdLocnTradeType) {
    throw new Error("putFdJrnlDataSql: fdLocnTradeType is required (RSL_FD_LOCN_TRADE_TYPE).");
  }

  const fpLiteral = String(fpUpId);
  const tradeTypeEsc = String(fdLocnTradeType).replace(/'/g, "''");

  return `
    -- put_fd_jrnl_data equivalent: populate HUB_STAGE_FD_FACT_RSL_JRNL
    -- for fp_id = ${fpLiteral}, trade_type = '${tradeTypeEsc}'.

    -- 1) Build TMP_HUB_STAGE_FD_FACT_RSL_JRNL as an empty clone
    DROP TABLE IF EXISTS ${fqn(hubStagingDb, "TMP_HUB_STAGE_FD_FACT_RSL_JRNL")};

    CREATE TABLE ${fqn(hubStagingDb, "TMP_HUB_STAGE_FD_FACT_RSL_JRNL")}
    CLUSTER BY ITRLOC, IDEPT AS
    SELECT *
    FROM ${fqn(hubStagingDb, "HUB_STAGE_FD_FACT_RSL_JRNL")}
    WHERE FALSE;

    -- 2) Insert mapped FD rows into TMP_*
    INSERT INTO ${fqn(hubStagingDb, "TMP_HUB_STAGE_FD_FACT_RSL_JRNL")} (
      ORIG_BATCH_ID,
      ITRDAT,
      ITRLOC,
      ITRTYP,
      ITRRET,
      ITRCST,
      IDEPT,
      CSDRSN,
      ISTYPE,
      CSRSTP
    )
    SELECT
      T1.BATCH_ID,              -- ORIG_BATCH_ID
      T1.FP_END_DATE_ID,        -- ITRDAT
      T2.LOCN_ID,               -- ITRLOC
      T1.INV_TXN_TYPE_ID,       -- ITRTYP
      T1.RETAIL,                -- ITRRET
      T1.COST,                  -- ITRCST
      T3.SRC_DEPT_ID,           -- IDEPT
      T1.REASON_CODE,           -- CSDRSN
      '01' AS SKU_TYPE,         -- ISTYPE
      'INV' AS REASON_TYPE      -- CSRSTP
    FROM ${fqn(RSL_DB, "RSL_FD_FACT_JRNL_IMP")} AS T1
    INNER JOIN ${fqn(RSL_DB, "RSL_LOOKUP_LOCN")} AS T2
      ON T2.ORIG_LOCN_ID = T1.LOCN_ID
     AND (CASE WHEN T2.STORE_DC_FLAG = 'S' THEN 1 ELSE 2 END) = T1.LOCN_TYPE
    INNER JOIN ${fqn(RSL_DB, "RSL_LOOKUP_DEPT")} AS T3
      ON T3.ORIG_SRC_DEPT_ID = T1.SRC_DEPT_ID
    INNER JOIN ${fqn(RSL_DB, "RSL_LOOKUP_DATE")} AS T4
      ON T4.DATE_ID = T1.FP_END_DATE_ID
    WHERE
      T2.TRADE_TYPE = '${tradeTypeEsc}'
      AND T4.FP_ID = ${fpLiteral};

    -- 3) Swap TMP_* into HUB_STAGE_FD_FACT_RSL_JRNL
    DROP TABLE IF EXISTS ${fqn(hubStagingDb, "HUB_STAGE_FD_FACT_RSL_JRNL")};

    CREATE TABLE ${fqn(hubStagingDb, "HUB_STAGE_FD_FACT_RSL_JRNL")} AS
    SELECT *
    FROM ${fqn(hubStagingDb, "TMP_HUB_STAGE_FD_FACT_RSL_JRNL")};

    DROP TABLE IF EXISTS ${fqn(hubStagingDb, "TMP_HUB_STAGE_FD_FACT_RSL_JRNL")};

    -- NOTE:
    --   Original bash then did:
    --     fd_rsl_jrnl_feed_name=HUB_FD_RSL_JRNL_FEED
    --     hub_get_batch_id + hub_notify_load(...)
    --   That hub + metadata behavior should be implemented
    --   in Composer / Cloud Run, not inside this SQL.
  `;
}

function getFdJrnlDataSql({ fdLocnTradeType }) {
  if (!fdLocnTradeType) {
    throw new Error("getFdJrnlDataSql: fdLocnTradeType is required (RSL_FD_LOCN_TRADE_TYPE).");
  }

  const tradeTypeEsc = String(fdLocnTradeType).replace(/'/g, "''");

  return `
    -- get_fd_jrnl_data equivalent: merge FD rows into RSL_STAGE_INV_JRNL_1
    BEGIN
      DECLARE hub_row_count INT64;

      -- Count rows coming from HUB in TMP_FD_RSL_STAGE_INV_JRNL
      SET hub_row_count = (
        SELECT COUNT(*)
        FROM ${fqn(RSL_STAGING_DB, "TMP_FD_RSL_STAGE_INV_JRNL")}
      );

      IF hub_row_count > 0 THEN
        -- 1) Delete existing FD-from-EDW rows for the FD trade_type
        DELETE FROM ${fqn(RSL_STAGING_DB, "RSL_STAGE_INV_JRNL_1")}
        WHERE
          ITRLOC IN (
            SELECT LOCN_ID
            FROM ${fqn(RSL_DB, "RSL_LOOKUP_LOCN")}
            WHERE TRADE_TYPE = '${tradeTypeEsc}'
          )
          AND ITRREF = 'FD_FROM_EDW';

        -- 2) Insert new FD rows from TMP_FD_RSL_STAGE_INV_JRNL
        INSERT INTO ${fqn(RSL_STAGING_DB, "RSL_STAGE_INV_JRNL_1")} (
          BATCH_ID,
          ORIG_BATCH_ID,
          ITRREF,
          ${fd_invaud_fields}
        )
        SELECT
          BATCH_ID,
          ORIG_BATCH_ID,
          'FD_FROM_EDW' AS ITRREF,
          ${fd_invaud_fields}
        FROM ${fqn(RSL_STAGING_DB, "TMP_FD_RSL_STAGE_INV_JRNL")};

      END IF;
    END;
  `;
}

function set_global_var(extract_id, value){
  if (!extract_id) {
    return `
      UPDATE edw_config.CONFIGS
      SET cfg = JSON_SET(cfg, '$.BEG_TRANS_DATE', TO_JSON(beg_date))
      WHERE script
    `;
  }
  else {
    return 
  }
}

function get_next_extract_id(extract_id) {
  const result = 'A' + String(extract_id).padStart(7, '0');
  const new_extract_id = extract_id + 1;

}

module.exports = {
  // small helpers
  getRslTypeFlag,
  getCountryCodesSql,
  transactionFilterSql,

  // core stage/hub helpers
  copyStageDataSql,
  truncateStagingTablesSql,
  recycleTransactionsSql,
  stageTransactionsSql,
  notifyHubSql,

  // higher-level / orchestration-related helpers
  getJrnlDataSql,
  loadDimensionsSql,
  addPeriodSql,
  deletePeriodSql,
  validateOp3FactsSql,
  rejectInvalidTxnsSql,
  runEventsSql,

  // FD helpers
  putFdJrnlDataSql,
  getFdJrnlDataSql
};
