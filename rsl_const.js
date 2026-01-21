const { RSL_STAGING_DB, RSL_DB } = require("includes/bash_rc.js");

// Keep the strings as close as possible to the original shell constants.
// BigQuery is fine with newlines/spacing in column lists.
const invaud_fields = `
   itrdat,itrloc,inumbr,itrtyp,itrqty,itrret,itrcst,itrreg,itrpos,
   itrevt,itrpre,itracf,idept,isdept,iclas,isclas,itrpov,itrsea,itrset,istype,ittid,
   itrref,pgmnam,lguser,cscsh,csrstp,csdrsn,itpdte,itrsdt,itrstm,itrdsc,itohno,
   xfr_from_locn_id,xfr_batch,xfr_source,op_order_nbr
`;

const fd_invaud_fields = `
   itrdat,itrloc,inumbr,itrtyp,itrqty,itrret,itrcst,itrreg,itrpos,
   itrevt,itrpre,itracf,idept,isdept,iclas,isclas,itrpov,itrsea,itrset,istype,ittid,
   pgmnam,lguser,cscsh,csrstp,csdrsn,itpdte,itrsdt,itrstm,itrdsc,itohno,
   xfr_from_locn_id,xfr_batch,xfr_source,op_order_nbr
`;

const hub_stage_fields = `batch_id,orig_batch_id,${invaud_fields}`;

// Hub consumer/feed names
const current_hub_consumer_name = "RSL_JRNL";
const early_hub_consumer_name   = "RSL_JRNL_EARLY";
const early_hub_feed_name       = "RSL_JRNL_EARLY";

// -----------------------------------------------------------------------------
// Placeholders (keep them behind helpers so you can change later)
// -----------------------------------------------------------------------------

// Placeholder: "current" FP id for RSL processing.
// Prefer to use rslLastLoadedFpSql() instead of this constant directly.
const RSL_FP_ID = 101;

// Placeholder: start date_id for the FPUP period.
// Prefer to use fpStartDateSql(fpExpr) instead of this constant directly.
const RSL_FPUP_START_DATE_ID = 20250101;

// Placeholder: allowed country codes (used in transaction filters).
// Example value: "'US','CA'" (note the quotes).
const COUNTRY_CODES_IN = "'US','CA'";

// -----------------------------------------------------------------------------
// Helper SQL snippets
// -----------------------------------------------------------------------------

// Returns a SQL expression that yields the last loaded FP
// (based on RSL_FACT_LEDGER).
function rslLastLoadedFpSql() {
  return `(SELECT MAX(FP_ID) FROM \`${RSL_DB}.RSL_FACT_LEDGER\`)`;
}

// Returns a SQL expression that yields MIN(DATE_ID) for a given FP.
// fpExpr should be a SQL expression (e.g. a number or a variable name).
function fpStartDateSql(fpExpr) {
  return `(SELECT MIN(DATE_ID) FROM \`${RSL_DB}.RSL_LOOKUP_DATE\` WHERE FP_ID = ${fpExpr})`;
}

// Returns a SQL expression that yields MAX(DATE_ID) for a given FP.
function fpEndDateSql(fpExpr) {
  return `(SELECT MAX(DATE_ID) FROM \`${RSL_DB}.RSL_LOOKUP_DATE\` WHERE FP_ID = ${fpExpr})`;
}

// Returns the country-code IN list to use inside "IN (...)".
// e.g. COUNTRY_CODES_IN = "'US','CA'" → " 'US','CA' "
function countryCodesInSql() {
  return COUNTRY_CODES_IN && COUNTRY_CODES_IN.trim()
    ? COUNTRY_CODES_IN
    : "''";
}

module.exports = {
  RSL_STAGING_DB,
  RSL_DB,

  invaud_fields,
  fd_invaud_fields,
  hub_stage_fields,
  current_hub_consumer_name,
  early_hub_consumer_name,
  early_hub_feed_name,

  RSL_FP_ID,
  RSL_FPUP_START_DATE_ID,
  COUNTRY_CODES_IN,

  rslLastLoadedFpSql,
  fpStartDateSql,
  fpEndDateSql,
  countryCodesInSql
};
