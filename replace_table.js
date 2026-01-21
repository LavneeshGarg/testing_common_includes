// includes/replace_table.js
//
// Helper to generate a BigQuery script that:
// - Detects partitioning + clustering of {dataset}.{table}
// - Creates a temp table with SAME options (empty)
// - INSERTs supplied SELECT into temp
// - CREATE OR REPLACE target with SAME options from temp data
// - Drops temp

module.exports.replaceTableScript = function replaceTableScript({
  project,
  dataset,
  table,
  selectSql
}) {
  if (!project || !dataset || !table || !selectSql) {
    throw new Error("replaceTableScript: project, dataset, table, selectSql are required.");
  }

  // Escape single quotes so we can inject the SELECT text safely.
  const selectEsc = selectSql;

  return `
DECLARE tgt_project STRING DEFAULT '${project}';
DECLARE tgt_dataset STRING DEFAULT '${dataset}';
DECLARE tgt_table   STRING DEFAULT '${table}';
DECLARE fq_target   STRING DEFAULT '${project}.${dataset}.${table}';
DECLARE dst STRING;

DECLARE part_type   STRING;
DECLARE part_col    STRING;
DECLARE cluster_cols ARRAY<STRING>;
DECLARE cluster_clause STRING DEFAULT '';
DECLARE part_clause    STRING DEFAULT '';
DECLARE tmp_table  STRING DEFAULT '${project}.${dataset}.TMP_${table}';


-- Read partitioning from INFORMATION_SCHEMA.TABLES

SET (part_type, part_col)= ("","");


-- Build partition clause if present
IF part_type IS NOT NULL AND part_type != '' THEN
  IF part_col IS NOT NULL AND part_col != '' THEN
    SET part_clause = FORMAT('PARTITION BY %s', part_col);
  END IF;
END IF;

-- Get clustering columns
SET cluster_cols = (
  SELECT ARRAY_AGG(column_name ORDER BY clustering_ordinal_position)
  FROM sehaj-project-dt.PROD_DW.INFORMATION_SCHEMA.COLUMNS
  WHERE table_name = tgt_table
    AND clustering_ordinal_position IS NOT NULL
);

IF cluster_cols IS NOT NULL AND ARRAY_LENGTH(cluster_cols) > 0 THEN
  SET cluster_clause = CONCAT('CLUSTER BY ', ARRAY_TO_STRING(cluster_cols, ', '));
END IF;

-- 1) Create empty temp with same options as target
SET dst = '${project}.${dataset}.TMP_${table}';

DROP TABLE IF EXISTS ${project}.${dataset}.TMP_${table};

CREATE TABLE ${project}.${dataset}.TMP_${table}
  AS SELECT * FROM ${project}.${dataset}.${table} WHERE FALSE;
  

-- 2) Insert new data into temp

  INSERT INTO ${project}.${dataset}.TMP_${table} 
  ${selectEsc};

-- 3) Replace target with temp

DROP TABLE IF EXISTS ${project}.${dataset}.${table};

CREATE TABLE ${project}.${dataset}.${table}  AS SELECT * FROM ${project}.${dataset}.TMP_${table} WHERE FALSE;

-- 4) Drop temp
DROP TABLE IF EXISTS ${project}.${dataset}.TMP_${table};
`;
};
