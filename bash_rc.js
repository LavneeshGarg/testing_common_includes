const { yyyymmdd } = require("./utils.js");

const STAGING_DB = "sehaj-project-dt.PROD_STAGE";
const TAX_DB = "sehaj-project-dt.PROD_TAX";
const TARGET_DB = "sehaj-project-dt.PROD_DW";
const TARGET_SC = "sehaj-project-dt.PROD_SC";
const EXTERN_DB = "sehaj-project-dt.PROD_EXTERN";
const RSL_DB = "sehaj-project-dt.PROD_RSL";
const ENT_DB = "sehaj-project-dt.PROD_ENT";
const MQT_DB = "sehaj-project-dt.PROD_MQT";
const OPS_DB = "sehaj-project-dt.edw_ops"
const RSL_STAGING_DB = "sehaj-project-dt.PROD_RSL_STAGE";
const GCSOutgoing = "sehaj-project-dt.stdtetlexternaltest001/outgoing";
const GCSLogs = "dt-edw-modernisation-dev/logs";
const ETL_CURR_DATE = yyyymmdd();


module.exports = {STAGING_DB, TAX_DB, TARGET_DB, TARGET_SC,RSL_STAGING_DB, EXTERN_DB, RSL_DB, ENT_DB, MQT_DB, OPS_DB, GCSOutgoing, GCSLogs, ETL_CURR_DATE};