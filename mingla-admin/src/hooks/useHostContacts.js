// #4847 B1: a host card's Contacts read (crm_host_contacts): the host, and their team by name and role only.
import { useEffect, useState } from "react";
import { fetchHostContacts } from "../services/crmService";

/** The host card's contacts read (team by name and role). */
export function useHostContacts(recordId, tick = 0) {
  const [state, setState] = useState({ key: null, data: null, error: null });
  const key = `${recordId}:${tick}`;
  useEffect(() => {
    if (!recordId) return undefined;
    let live = true;
    fetchHostContacts(recordId).then((data) => { if (live) setState({ key, data, error: null }); },
      (error) => { if (live) setState({ key, data: null, error }); });
    return () => { live = false; };
  }, [recordId, key]);
  return { loading: state.key !== key && !state.data, data: state.data, error: state.error, retry: () => setState((s) => ({ ...s, key: null })) };
}

