function rsl_ext_dump_table_query(params) {
  const {
    extractTable,
    extractName,
    extractId,
    delim
  } = params;

  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const extDate = `${yyyy}${mm}${dd}`;

  const gcsExportPath = `${extDate}/${extractTable}/${extractName}.${extractId}.txt*.csv`;
  const gcsFile = `gs://${bash_rc.GCSOutgoing}/${gcsExportPath}`;

  return `
EXPORT DATA
  OPTIONS(
    uri = '${gcsFile}',
    format = 'CSV',
    overwrite = true,
    header = true,
    field_delimiter = '${delim}'
  )
AS
SELECT *
FROM \`${bash_rc.RSL_STAGING_DB}.${extractTable}\`;
`;
}

module.exports = {
  rsl_ext_dump_table_query,
};