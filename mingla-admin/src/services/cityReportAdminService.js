// Issue #5023: Host city report. The server checks is_admin_user on every call, and every change answers with the
// whole page as it now stands.
import { supabase } from "../lib/supabase";

async function call(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw Object.assign(new Error(error.message || "No answer"), { code: error.code, details: error.details });
  return data;
}

export const fetchCityReportOverview = () => call("admin_city_report_overview");
export const setCityReport = ({ visible = null, scanning = null }) => call("admin_city_report_set", { p_visible: visible, p_scanning: scanning });
export const retryCityReport = (reportId) => call("admin_city_report_retry", { p_report_id: reportId });
export const switchCityReport = (reportId, on) => call("admin_city_report_switch", { p_report_id: reportId, p_on: on });
export const scanCityReport = (reportId) => call("admin_city_report_scan", { p_report_id: reportId });
export const saveCityReport = (reportId, rev, { sites = null, pages = null, scan = false }) =>
  call("admin_city_report_save", { p_report_id: reportId, p_rev: rev, p_sites: sites, p_pages: pages, p_scan: scan });
export const saveCityReportList = (key, rev, sites) => call("admin_city_report_save_list", { p_key: key, p_rev: rev, p_sites: sites });
export const followCountryList = (reportId, rev) => call("admin_city_report_follow", { p_report_id: reportId, p_rev: rev });
export const addCityReport = (cityId, on, copyReportId = null) => call("admin_city_report_add", { p_city_id: cityId, p_on: on, p_copy_report: copyReportId });
export const undoCityReportChange = (changeId) => call("admin_city_report_undo", { p_change_id: changeId });
export const startSiteTry = (reportId, site) => call("admin_city_report_try", { p_report_id: reportId, p_site: site });
export const readSiteTry = (tryId) => call("admin_city_report_try_result", { p_try_id: tryId });
