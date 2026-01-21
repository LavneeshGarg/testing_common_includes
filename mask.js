const MAP = {
    DT_CATALYST_ITEM_CONFIG: {
      consumer: "HUB_DT_CATALYST_ITEM_CONFIG_CONSUMER",
      staging_table: "SC_STAGE_DT_CATALYST_ITEM_CONFIG"
    },
    FD_CATALYST_ITEM_CONFIG: {
      consumer: "HUB_FD_CATALYST_ITEM_CONFIG_CONSUMER",
      staging_table: "SC_STAGE_FD_CATALYST_ITEM_CONFIG"
    },
    DT_CATALYST_ITEM: {
      consumer: "HUB_DT_CATALYST_ITEM_CONSUMER",
      staging_table: "SC_STAGE_DT_CATALYST_ITEM"
    },
    FD_CATALYST_ITEM: {
      consumer: "HUB_FD_CATALYST_ITEM_CONSUMER",
      staging_table: "SC_STAGE_FD_CATALYST_ITEM"
    },
  
    DT_CATALYST_FDT_TRANORDHDR: {
      consumer: "HUB_DT_CATALYST_FDT_TRANORDHDR_CONSUMER",
      staging_table: "SC_STAGE_DT_CATALYST_TRANORDHDR"
    },
    FD_CATALYST_FDT_TRANORDHDR: {
      consumer: "HUB_FD_CATALYST_FDT_TRANORDHDR_CONSUMER",
      staging_table: "SC_STAGE_FD_CATALYST_TRANORDHDR"
    },
  
    DT_CATALYST_OUTORDDTL: {
      consumer: "HUB_DT_CATALYST_OUTORDDTL_CONSUMER",
      staging_table: "SC_STAGE_DT_CATALYST_ORDDTL",
      banner: "DT"
    },
    FD_CATALYST_OUTORDDTL: {
      consumer: "HUB_FD_CATALYST_OUTORDDTL_CONSUMER",
      staging_table: "SC_STAGE_FD_CATALYST_ORDDTL",
      banner: "FD"
    },
  
    DT_CATALYST_OUTORDHDR_V2: {
      consumer: "HUB_DT_CATALYST_OUTORDHDR_V2_CONSUMER",
      staging_table: "SC_STAGE_DT_CATALYST_ORDHDR",
      banner: "DT"
    },
    FD_CATALYST_OUTORDHDR_V2: {
      consumer: "HUB_FD_CATALYST_OUTORDHDR_V2_CONSUMER",
      staging_table: "SC_STAGE_FD_CATALYST_ORDHDR",
      banner: "FD"
    },
  
    DT_MANUAL_SKU_LIST: {
      consumer: "HUB_DT_MANUAL_SKU_LIST_CONSUMER",
      staging_table: "SC_STAGE_XREF_DT_MANUAL_SKU_LIST",
      banner: "DT"
    },
    FD_MANUAL_SKU_LIST: {
      consumer: "HUB_FD_MANUAL_SKU_LIST_CONSUMER",
      staging_table: "SC_STAGE_XREF_FD_MANUAL_SKU_LIST",
      banner: "FD"
    },
  
    FDDT_OTM_SHIPMENT: {
      consumer: "HUB_FDDT_OTM_SHIPMENT_CONSUMER",
      staging_table: "SC_STAGE_FACT_OTM_SHIPMENT"
    }
  };
  
  
  function resolveMask(maskId) {
    const m = MAP[maskId];

    return m;
  }
  
  module.exports = { resolveMask };
  