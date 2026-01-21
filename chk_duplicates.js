// includes/chk_duplicates.js
const DEF_DB = dataform.projectConfig.defaultDatabase || "";
const DEF_SCHEMA = dataform.projectConfig.defaultSchema || "";

/**
 * Hard-stop if duplicates exist on the given key columns.
 * Call from a .sqlx operation: ${chk_duplicates.stopIfDuplicates({...})}
 *
 * Options:
 *   - tableFQN: fully qualified table expression, e.g. ref("MY_MODEL")
 *   - db      : dataset/schema (used if no tableFQN), defaults to project default schema
 *   - table   : table name (used if no tableFQN)
 *   - columns : string or string[] of key columns (backtick reserved words yourself)
 *   - partition_where : optional SQL predicate to limit scan
 */

exports.stopIfDuplicates = ({
  tableFQN,
  db = DEF_SCHEMA,
  table,
  columns,
  partition_where = ""
}) => {
  if (!tableFQN && (!db || !table)) {
    throw new Error("Provide tableFQN (e.g. ref('model')) or both db and table.");
  }
  const cols = Array.isArray(columns) ? columns.join(", ") : String(columns);
  if (!cols || !cols.trim()) {
    throw new Error('Missing "columns". Provide a comma-separated string or an array.');
  }

  const fromFqn = tableFQN
    ? tableFQN
    : `\`${db}.${table}\``;

  const where = partition_where && partition_where.trim()
    ? `WHERE ${partition_where}`
    : "";

  // BigQuery scripting with ASSERT to fail the job if duplicates exist.
  return `
    DECLARE _dup_cnt INT64;

    SET _dup_cnt = (
      SELECT COUNT(*) FROM (
        SELECT ${cols}
        FROM ${fromFqn}
        ${where}
        GROUP BY ${cols}
        HAVING COUNT(*) > 1
      )
    );

    ASSERT _dup_cnt = 0 AS 'Duplicate keys found; failing run';
  `;
};
