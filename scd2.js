function q(id) { return `\`${String(id).replace(/`/g, "")}\``; }

exports.scd2Snapshot = function scd2Snapshot(cfg) {
  if (!cfg?.name) throw new Error("scd2Snapshot: cfg.name is required.");
  if (!cfg?.tgtDataset) throw new Error(`scd2Snapshot[${cfg.name}]: cfg.tgtDataset is required.`);
  if (!cfg?.srcDataset || !cfg?.srcTable) throw new Error(`scd2Snapshot[${cfg.name}]: srcDataset/srcTable are required.`);
  if (!Array.isArray(cfg.businessKey) || cfg.businessKey.length === 0) {
    throw new Error(`scd2Snapshot[${cfg.name}]: businessKey is required.`);
  }

  const PROJECT = dataform.projectConfig.defaultDatabase;

  const insertedAtCol = cfg.insertedAtCol || "INSERTED_AT";
  const updatedAtCol = cfg.updatedAtCol || "UPDATED_AT";
  const surrogateKeyCol = cfg.surrogateKeyCol || "dim_sk";
  const nowTs = `CURRENT_TIMESTAMP()`;
  // Use UPDATED_AT (or INSERTED_AT / fallback) as the effective event timestamp.
  const eventTsExpr = `COALESCE(${q(updatedAtCol)}, ${q(insertedAtCol)}, TIMESTAMP('1970-01-01 00:00:00+00'))`;
  // Deterministic surrogate key per (businessKey, start_date) version.
  const surrogateKeyExpr = cfg.surrogateKeyExpr || `FARM_FINGERPRINT(CONCAT(${
    cfg.businessKey.map(c => `CAST(S.${q(c)} AS STRING)`).join(", ")
  }, CAST(S.event_ts AS STRING)))`;

  const srcFQN = `\`${PROJECT}.${cfg.srcDataset}.${cfg.srcTable}\``;
  const tgtFQN = `\`${PROJECT}.${cfg.tgtDataset}.${cfg.name}\``;

  const keyEq   = cfg.businessKey.map(c => `T.${q(c)} = S.${q(c)}`).join(" AND ");
  const keyCols = cfg.businessKey.map(q).join(", ");

  // Columns that drive versioning. If not provided, we do NOT create versions on timestamp alone.
  const trackedColumns = Array.isArray(cfg.trackedColumns) ? cfg.trackedColumns : [];

  // For closing an active row on change: compare current active (T) vs incoming (S)
  const changePredicateClose = trackedColumns.length
    ? trackedColumns.map(c =>
        `IFNULL(CAST(T.${q(c)} AS STRING), '§NULL§') != IFNULL(CAST(S.${q(c)} AS STRING), '§NULL§')`
      ).join(" OR ")
    : "FALSE";

  // For inserting a new version: compare incoming (S) vs current active (A)
  const changePredicateInsert = trackedColumns.length
    ? trackedColumns.map(c =>
        `IFNULL(CAST(A.${q(c)} AS STRING), '§NULL§') != IFNULL(CAST(S.${q(c)} AS STRING), '§NULL§')`
      ).join(" OR ")
    : "FALSE";

  // Incremental filter: only rows with event_ts >= last processed start_date (any version).
  const lastProcessedTs = `(SELECT MAX(start_date) FROM ${tgtFQN})`;
  const cutoffFilter = `(${lastProcessedTs} IS NULL OR ${eventTsExpr} >= ${lastProcessedTs})`;

  // Filtered source for incremental processing
  const sourceSubq = `
    SELECT
      *,
      ${eventTsExpr} AS event_ts
    FROM ${srcFQN}
    WHERE ${cutoffFilter}
  `;

  // Full source used for soft delete detection
  const sourceSubqAll = `
    SELECT
      *,
      ${eventTsExpr} AS event_ts
    FROM ${srcFQN}
  `;

  // Create SCD2 table if not exists
  const ddl = `
  CREATE TABLE IF NOT EXISTS ${tgtFQN}
  PARTITION BY DATE(start_date)
  CLUSTER BY ${keyCols}
  AS
    SELECT
      * EXCEPT(${q(insertedAtCol)}, ${q(updatedAtCol)}),
      CAST(NULL AS INT64) AS ${q(surrogateKeyCol)},
      CAST(NULL AS TIMESTAMP) AS start_date,
      CAST(NULL AS TIMESTAMP) AS end_date,
      CAST(NULL AS BOOL) AS isActive
    FROM ${srcFQN}
  WHERE 1=0;
  `;

  // Close active rows ONLY when tracked columns changed and event_ts advanced
  const closeChanged = `
  MERGE ${tgtFQN} T
  USING (${sourceSubq}) S
  ON (${keyEq})
  WHEN MATCHED
    AND T.isActive = TRUE
    AND (S.event_ts > T.start_date)
    AND (${changePredicateClose})
  THEN
    UPDATE SET T.end_date = S.event_ts, T.isActive = FALSE;
  `;

  // Optional soft delete: keys missing in source → close active rows
  const closeMissing = cfg.softDelete ? `
  MERGE ${tgtFQN} T
  USING (${sourceSubqAll}) S
  ON (${keyEq})
  WHEN NOT MATCHED BY SOURCE
    AND T.isActive = TRUE
  THEN
    UPDATE SET T.end_date = ${nowTs}, T.isActive = FALSE;
  ` : ``;

  // Insert new active versions ONLY when:
  // - key has no active row (new key), OR
  // - tracked columns differ vs current active row
  // Also: prevent duplicate insert for same (business_key, start_date)
  const insertFresh = `
  INSERT INTO ${tgtFQN}
  SELECT
    S.* EXCEPT(${q(insertedAtCol)}, ${q(updatedAtCol)}, event_ts),
    ${surrogateKeyExpr} AS ${q(surrogateKeyCol)},
    S.event_ts AS start_date,
    NULL AS end_date,
    TRUE AS isActive
  FROM (${sourceSubq}) S
  LEFT JOIN ${tgtFQN} A
    ON ${cfg.businessKey.map(c => `A.${q(c)} = S.${q(c)}`).join(" AND ")}
   AND A.isActive = TRUE
  LEFT JOIN ${tgtFQN} E
    ON ${cfg.businessKey.map(c => `E.${q(c)} = S.${q(c)}`).join(" AND ")}
   AND E.start_date = S.event_ts
  WHERE E.${q(cfg.businessKey[0])} IS NULL
    AND (
      A.${q(cfg.businessKey[0])} IS NULL
      OR (${changePredicateInsert})
    );
  `;

  const queries = [ddl, closeChanged, closeMissing, insertFresh].filter(Boolean);
  return queries.join("\n\n");
};
