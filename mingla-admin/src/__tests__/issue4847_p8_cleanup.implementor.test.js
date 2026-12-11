// Issue #4847 P8 — the retired Hosts and creators board stays gone, the saved views go through the one ops_
// caller, and an automation step's words render with unique keys.
//
// FAILS-ON-REVERT: restoring pages/PipelinePage.jsx fails C-1; moving the saved-view RPCs back into
// crmService.js fails C-2; keying the editor's blocks by block.id alone fails C-3.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

describe("C-1 the old Hosts and creators board is gone", () => {
  it("none of the retired files is back", () => {
    for (const f of ["pages/PipelinePage.jsx", "pages/HostsAndCreatorsHub.jsx", "components/crm/PipelineBoard.jsx",
      "components/crm/PipelineToolbar.jsx", "components/crm/CallsQueue.jsx", "components/crm/CrmLayer.jsx",
      "components/crm/HygieneViews.jsx", "components/outreach/FunnelStrip.jsx", "components/outreach/OutreachContext.js",
      "components/outreach/ResetDueModal.jsx", "lib/crmLayers.js"]) {
      assert.equal(fs.existsSync(path.join(SRC, f)), false, f);
    }
  });
});

describe("C-2 saved views", () => {
  it("opsService.js sends the ops_ saved-view RPCs; crmService.js only re-exports them", () => {
    assert.match(read("services/opsService.js"), /export const fetchSavedViews = \(\) => call\(\(\) => supabase\.rpc\("ops_saved_views_list"\)\);/);
    assert.match(read("services/crmService.js"), /export \{ fetchSavedViews, saveView, deleteView \} from "\.\/opsService";/);
    assert.doesNotMatch(read("services/crmService.js"), /rpc\("ops_/);
  });
});

describe("C-3 the email editor keys every block", () => {
  it("a block with no id still gets a unique key", () => {
    assert.match(read("components/email/EmailBodyEditor.jsx"), /\{value\.map\(\(block, i\) => \([\s\S]{0,200}key=\{block\.id \?\? `block-\$\{i\}`\}/);
  });
});
