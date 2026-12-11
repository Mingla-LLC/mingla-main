// Issue #4847 S10 — the host card's "What we need" link: host.usemingla.com/setup/<token>, no sign-in,
// five items, 30 days. Making a link copies it; the "What we need" automation sends it by email.
import { useState } from "react";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { useToast } from "../../context/ToastContext";
import { Box, FOCUS } from "./WorkKit";

export function UploadLinkBox({ record }) {
  const { addToast } = useToast();
  const [link, setLink] = useState(null);
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try {
      const r = await crm.createUploadLink(record.id);
      setLink(r);
      await navigator.clipboard?.writeText(r.url).catch(() => {});
      addToast({ variant: "success", title: "Upload link copied", description: "It works for 30 days. Files land on this card." });
    } catch (e) { addToast({ variant: "error", title: "No link made", description: errorWords(e) }); }
    finally { setBusy(false); }
  };
  return (
    <Box title="What we need">
      <div className="flex flex-col gap-2 p-3 text-[13px]">
        <p className="text-[var(--a-text2)]">Logo, photos, menu or prices, team emails and the first paid date, on one page with no sign-in. Bank details stay in the Host app.</p>
        <button type="button" data-upload-link="" disabled={busy} onClick={make} className={`min-h-11 self-start whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 font-semibold ${FOCUS}`}>{busy ? "Making…" : "Copy upload link"}</button>
        {link && <p data-upload-url="" className="break-all font-mono text-[12px]">{link.url}</p>}
      </div>
    </Box>
  );
}
