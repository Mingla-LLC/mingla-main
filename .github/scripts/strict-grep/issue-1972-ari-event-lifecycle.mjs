#!/usr/bin/env node
// #1972 Class A event-lifecycle contract. The self-test performs true source
// mutations and proves each load-bearing invariant fails on revert.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");

export function check(sources) {
  const failures = [];
  const {
    migration,
    tools,
    domains,
    confirm,
    coverEdge,
    coverService,
    editor,
    menu,
    parseMenu,
    parsePlay,
    agentChat,
    ari10x,
  } = sources;
  for (const token of [
    "IF v_event.status = 'draft' THEN",
    "v_event.theme#>'{business_draft,when}'",
    "v_event.theme#>'{business_draft,multiDates}'",
    "v_event.theme#>'{business_draft,recurrenceRule}'",
    "v_event.theme#>'{business_draft,requestedVisibility}'",
    "v_event.theme#>'{business_draft,location}'",
  ]) if (!migration.includes(token)) failures.push(`draft topology preservation missing ${token}`);
  for (const token of [
    "e.theme#>'{business_draft,tickets}'",
    "business_resolve_event_local_datetime",
    "event_date_dst_invalid",
    "CREATE OR REPLACE FUNCTION public.business_update_live_event_atomic",
    "WHEN 'patch_event_when' THEN\n      v_result:=public.business_update_live_event_atomic(",
    "FROM PUBLIC,anon,authenticated;\nGRANT EXECUTE ON FUNCTION public.business_update_live_event(uuid,jsonb,text,integer)\n  TO service_role;",
    "public.business_patch_event_taxonomy(\n    uuid,text,text[],text[],text[],numeric,numeric,text,text\n  ) TO service_role;",
    "v_payload:=jsonb_set(v_payload,'{visibility}'",
    "v_core ? 'visibility'",
    "COALESCE(v_core->>'visibility','') NOT IN('public','unlisted','private')",
  ]) if (!migration.includes(token)) failures.push(`round-three lifecycle contract missing ${token}`);
  for (const token of [
    "CREATE OR REPLACE FUNCTION public.business_assert_event_visibility",
    "p_value IS NULL OR jsonb_typeof(p_value) IS DISTINCT FROM 'string'",
    "v_visibility NOT IN('public','unlisted','private')",
    "p_payload#>'{theme,business_draft,requestedVisibility}'",
    "p_args->'visibility'",
    "CREATE TRIGGER business_guard_event_publish_visibility",
    "NEW.theme#>'{business_event,requestedVisibility}'",
    "WHEN 'unlisted' THEN 'hidden'",
    "NEW.visibility IS DISTINCT FROM v_expected_live_visibility",
    "COALESCE(NEW.theme,'{}'::jsonb) ? 'business_event'",
    "COALESCE(OLD.theme,'{}'::jsonb) ? 'business_draft'",
  ]) if (!migration.includes(token)) failures.push(`closed visibility contract missing ${token}`);
  // #3355 P7 added "timezone" to the required list; the rule is that
  // visibility stays an explicit, required choice, wherever it sits.
  // #4599 W3/W4: brand_id and timezone left the required list because the
  // server fills them (the active brand, the brand's saved zone) before
  // authorization. Visibility is still required, brand_id is still in the
  // schema, and the server fill must stay on every write path.
  const createEvent = tools.slice(
    tools.indexOf('name: "create_event"'),
    tools.indexOf("executor", tools.indexOf('name: "create_event"')),
  );
  if (!/required: \[(?:"[a-z_]+", )*"visibility"(?:, "[a-z_]+")*\]/.test(createEvent))
    failures.push("Ari create schema does not require an explicit visibility choice");
  if (!/\bbrand_id: \{/.test(createEvent))
    failures.push("Ari create schema dropped brand_id");
  if (!/required: \[[^\]]*"brand_id"/.test(createEvent)) {
    if ((agentChat.match(/bindActiveBrandArg\(/g) ?? []).length < 4)
      failures.push("brand_id is optional but the server does not fill it on every write path");
    if (!ari10x.includes("return { ...args, brand_id: activeBrandId };"))
      failures.push("brand_id is optional but bindActiveBrandArg no longer fills the active brand");
  }
  if ((migration.match(/business_assert_event_visibility\(/g) ?? []).length < 8)
    failures.push("closed visibility validator is not shared by every lifecycle boundary");
  for (const token of [
    "(SELECT min(start_at) FROM public.event_dates WHERE event_id=p_event_id)<=now()",
    "public.waitlist_entries WHERE event_id=p_event_id",
    "public.scan_events WHERE event_id=p_event_id",
    "event_unpublish_has_commitments",
  ]) if (!migration.includes(token)) failures.push(`unpublish fail-closed contract missing ${token}`);
  for (const token of [
    "CREATE OR REPLACE FUNCTION public.terminalize_agent_pending_action",
    "agent_pending_action_terminal_receipts",
    "current_setting('request.jwt.claims',true)",
    "v_claims->>'role' IS DISTINCT FROM 'service_role'",
    "trusted_terminal_attestation_required",
    "pending_action_cas_conflict",
    "operation_receipt_required",
  ]) if (!migration.includes(token)) failures.push(`atomic terminal owner missing ${token}`);
  const terminalOwner = migration.slice(
    migration.indexOf("CREATE OR REPLACE FUNCTION public.terminalize_agent_pending_action"),
    migration.indexOf("CREATE TABLE IF NOT EXISTS public.event_cover_selections"),
  );
  if (terminalOwner.includes("request.jwt.claim.role"))
    failures.push("terminal owner trusts the legacy dotted scalar role");
  const coverAttestationOwner = migration.slice(
    migration.indexOf("CREATE OR REPLACE FUNCTION public.business_register_event_cover_selection"),
    migration.indexOf("CREATE OR REPLACE FUNCTION public.business_assert_event_visibility"),
  );
  for (const token of [
    "current_setting('request.jwt.claims',true)",
    "v_claims->>'role' IS DISTINCT FROM 'service_role'",
    "OR p_user_id IS NULL",
    "trusted_cover_attestation_required",
  ]) if (!coverAttestationOwner.includes(token))
    failures.push(`cover attestation authority missing ${token}`);
  if (coverAttestationOwner.includes("request.jwt.claim.role"))
    failures.push("cover attestation trusts the legacy dotted scalar role");
  for (const token of [
    "RECEIPT_BACKED_TOOL_NAMES",
    "RECEIPT_BACKED_EVENT_TOOL_NAMES",
    "RECEIPT_BACKED_EVENT_TOOL_NAMES.has(pending.tool_name)",
    '"terminalize_agent_pending_action"',
    '.select("id, status").maybeSingle()',
  ]) if (!confirm.includes(token)) failures.push(`confirmation recovery contract missing ${token}`);
  for (const token of ["when_mode:", "multi_dates:", "recurrence_rule:", "p_upcoming_only:"])
    if (!tools.includes(token)) failures.push(`Ari event input contract missing ${token}`);
  for (const token of ["brand_id: UUID", "clear_cover:"])
    if (!domains.includes(token)) failures.push(`cover tool schema missing ${token}`);
  for (const token of [
    "trusted_cover_attestation_required",
    "business_clear_event_cover_media",
    "assert_event_cover_selection_source",
  ]) if (!migration.includes(token)) failures.push(`cover SQL trust boundary missing ${token}`);
  for (const token of ["api.pexels.com/v1/photos/", "api.giphy.com/v1/gifs/", "SUPABASE_SERVICE_ROLE_KEY"])
    if (!coverEdge.includes(token)) failures.push(`provider attestation missing ${token}`);
  for (const token of [
    "p_credit: verifiedMetadata.credit",
    "p_credit_url: verifiedMetadata.creditUrl",
    "p_alt: verifiedMetadata.alt",
  ]) if (!coverEdge.includes(token)) failures.push(`provider metadata attestation missing ${token}`);
  if (!coverService.includes('functions.invoke(\n    "event-cover-attest-selection"'))
    failures.push("Business cover service bypasses trusted Edge attestation");
  if (!editor.includes("await patchPublishedEventAtomically("))
    failures.push("Business live editor bypasses the atomic mutation owner");
  for (const staleOwner of [
    "await patchPublishedEventCore(",
    "await patchPublishedEventTaxonomy(",
    "await patchPublishedEventWhen(",
    "await patchPublishedEventPricingSwitches(",
    "await setEventCover(",
    "await clearEventCover(",
  ]) if (editor.includes(staleOwner)) failures.push(`Business live editor retains fragmented owner ${staleOwner}`);
  for (const [name, source] of [["menu", parseMenu], ["play", parsePlay]]) {
    if (!source.includes("biz_brand_effective_rank_for_caller"))
      failures.push(`${name} parser lacks delegated event-manager authorization`);
    if (!source.includes('rpc("issue_1973_create_snap_proposals"'))
      failures.push(`${name} parser lacks the server-owned atomic proposal boundary`);
    if (source.includes('.from("agent_pending_actions").insert'))
      failures.push(`${name} parser reintroduces caller-JWT table INSERT`);
    if (source.includes("buildServiceClient") || source.includes("pendingStateClient"))
      failures.push(`${name} parser reintroduces a service-role proposal bypass`);
  }
  const liveBlock = menu.slice(menu.indexOf('if (status === "live"'), menu.indexOf("// Cancel event"));
  if (liveBlock.includes("onUnpublish")) failures.push("live event still exposes impossible unpublish action");

  return failures;
}

const sources = {
  migration: read("supabase/migrations/20270422001972_issue_1972_ari_event_lifecycle.sql"),
  tools: read("supabase/functions/_shared/agentTools.ts"),
  domains: read("supabase/functions/_shared/agentDomainTools.ts"),
  confirm: read("supabase/functions/agent-confirm-action/index.ts"),
  coverEdge: read("supabase/functions/event-cover-attest-selection/index.ts"),
  coverService: read("mingla-business/src/services/eventCoverMediaService.ts"),
  editor: read("mingla-business/src/components/event/EditPublishedScreen.tsx"),
  menu: read("mingla-business/src/components/event/EventManageMenu.tsx"),
  parseMenu: read("supabase/functions/parse-restaurant-menu/index.ts"),
  parsePlay: read("supabase/functions/parse-play-activities/index.ts"),
  agentChat: read("supabase/functions/agent-chat/index.ts"),
  ari10x: read("supabase/functions/_shared/agentAri10xTools.ts"),
};

if (process.argv.includes("--self-test")) {
  const good = check(sources);
  const mutations = [
    { ...sources, migration: sources.migration.replace("IF v_event.status = 'draft' THEN", "IF false THEN") },
    { ...sources, migration: sources.migration.replace("public.waitlist_entries WHERE event_id=p_event_id", "public.waitlist_entries WHERE false") },
    { ...sources, confirm: sources.confirm.replace("RECEIPT_BACKED_EVENT_TOOL_NAMES.has(pending.tool_name)", "true") },
    { ...sources, coverEdge: sources.coverEdge.replace("api.pexels.com/v1/photos/", "example.invalid/photos/") },
    { ...sources, migration: sources.migration.replace("CREATE OR REPLACE FUNCTION public.business_update_live_event_atomic", "CREATE OR REPLACE FUNCTION public.business_update_live_event_fragmented") },
    { ...sources, editor: sources.editor.replace("await patchPublishedEventAtomically(", "await patchPublishedEventCore(") },
    { ...sources, parseMenu: sources.parseMenu.replace("issue_1973_create_snap_proposals", "removed_snap_boundary") },

    { ...sources, migration: sources.migration.replace("v_event.theme#>'{business_draft,requestedVisibility}'", "'public'::jsonb") },
    { ...sources, migration: sources.migration.replace("v_event.theme#>'{business_draft,location}'", "'null'::jsonb") },
    { ...sources, migration: sources.migration.replace("v_core ? 'visibility'", "false") },

    { ...sources, migration: sources.migration.replace("v_visibility NOT IN('public','unlisted','private')", "false") },
    { ...sources, migration: sources.migration.replace("CREATE TRIGGER business_guard_event_publish_visibility", "CREATE TRIGGER removed_publish_visibility_guard") },
    { ...sources, migration: sources.migration.replace("NEW.visibility IS DISTINCT FROM v_expected_live_visibility", "false") },
    { ...sources, migration: sources.migration.replace("COALESCE(NEW.theme,'{}'::jsonb) ? 'business_event'", "true") },
    // Drop visibility whatever follows it (the list now ends with "timezone").
    { ...sources, tools: sources.tools.replace('required: ["title", "when_mode", "visibility"]', 'required: ["title", "when_mode"]') },
    { ...sources, agentChat: sources.agentChat.replace(/bindActiveBrandArg\(/g, "keepArgs(") },
    { ...sources, ari10x: sources.ari10x.replace("return { ...args, brand_id: activeBrandId };", "return args;") },

    { ...sources, migration: sources.migration.replace("current_setting('request.jwt.claims',true)", "current_setting('request.jwt.claim.role',true)") },
    { ...sources, migration: sources.migration.replace(
      "DECLARE v_brand_id uuid;v_claims jsonb;",
      "DECLARE v_brand_id uuid;v_claims jsonb; -- request.jwt.claim.role",
    ) },
  ];
  const undetected = mutations.filter((mutation) => check(mutation).length === 0);
  if (good.length || undetected.length) {
    console.error("issue-1972 self-test FAIL", { good, undetected: undetected.length });
    process.exit(1);
  }
  console.log("issue-1972 self-test PASS: clean sources pass; topology, dependency, replay, provenance, and CI reverts fail.");
  process.exit(0);
}

const failures = check(sources);
if (failures.length) {
  console.error("issue-1972-ari-event-lifecycle FAIL:\n" + failures.map((failure) => `  - ${failure}`).join("\n"));
  process.exit(1);
}
console.log("issue-1972-ari-event-lifecycle PASS.");
