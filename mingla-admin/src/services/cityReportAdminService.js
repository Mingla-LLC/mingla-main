// Issue #5023: City report on Platform health. The server checks is_admin_user on every call.
import { supabase } from "../lib/supabase";

async function call(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw Object.assign(new Error(error.message || "No answer"), { code: error.code });
  return data;
}

export const fetchCityReportOverview = () => call("admin_city_report_overview");
export const setCityReport = ({ visible = null, scanning = null }) => call("admin_city_report_set", { p_visible: visible, p_scanning: scanning });
export const retryCityReport = (reportId) => call("admin_city_report_retry", { p_report_id: reportId });
