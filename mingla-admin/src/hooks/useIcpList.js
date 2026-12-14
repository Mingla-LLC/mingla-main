// Issue #4847 U10 — the ICPs a Forms qualifier block can be fixed to (crm_config, the Hosts and Creators lists).
// The service is loaded on use, so the Forms builder does not pull the Hosts and Creators session into its
// own module graph (its render harness stubs the services it needs and nothing more).
import { useEffect, useState } from "react";

export function useIcpList(pipeline) {
  const [state, setState] = useState({ icps: [], error: null, loading: true });
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    import("../services/crmService")
      .then((m) => (typeof m.fetchConfig === "function" ? m.fetchConfig() : null))
      .then((cfg) => { if (live) setState({ icps: (cfg?.pipelines?.[pipeline]?.icps || []).filter((i) => !i.retired), error: null, loading: false }); },
        (error) => { if (live) setState({ icps: [], error, loading: false }); });
    return () => { live = false; };
  }, [pipeline]);
  return state;
}
