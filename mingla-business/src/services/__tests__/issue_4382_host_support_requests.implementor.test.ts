/* eslint-disable import/first */
/**
 * #4382 Wave 4 — Host app support requests (implementor).
 *
 * Replaces supportService.test.ts, which pinned the retired
 * create_support_ticket(p_subject, p_brand_id) call.
 *
 * Pins:
 *   - create: issue_4382_create_customer_ticket with p_app 'host', topic,
 *     summary, details, attachment ids, brand and client_meta; client_meta
 *     carries only app/device keys, never a location;
 *   - screenshots: register (issue_4382_register_support_attachment, kind
 *     image, the backend's MIME) then upload to exactly the returned path in
 *     the private support-attachments bucket; more than 10, over 10 MB or a
 *     non-image never reach the server;
 *   - "My requests" is filtered to requester = me (staff who are also hosts
 *     no longer see the whole queue) and never lists an internal ticket;
 *   - send: text, screenshots or both through support-send; a 409 from a
 *     closed request becomes a ticket_closed error;
 *   - the thread's composer is replaced by "Start a new request" when the
 *     request is closed; the banner follows status and the next update.
 *
 *   - Product banner: issue_4382_ticket_product_stage drives "Passed to our
 *     product team", "Product team: being built" and "Product team: final
 *     checks"; a stage the server does not send (shipped, told) shows none.
 *
 * FAILS-ON-REVERT: dropping `.eq("requester_user_id", userId)` from
 * listOwnSupportTickets, adding a location key through buildSupportClientMeta,
 * changing p_app away from 'host', or returning "composer" for a closed
 * request turns this red.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";

type DbResult = Promise<{ data: unknown; error: unknown }>;
const rpcMock = jest.fn<(...args: unknown[]) => DbResult>();
const invokeMock = jest.fn<(...args: unknown[]) => DbResult>();
const uploadMock = jest.fn<(...args: unknown[]) => DbResult>();
const storageFromMock = jest.fn((..._a: unknown[]) => ({ upload: uploadMock }));
const calls: { method: string; args: unknown[] }[] = [];
let listResult: { data: unknown; error: unknown } = { data: [], error: null };
let memberResult: { data: unknown; error: unknown } = { data: [], error: null };
let messageResult: { data: unknown; error: unknown } = { data: [], error: null };

function chain(table = ""): Record<string, unknown> {
  const builder: Record<string, unknown> = {};
  // The brand-membership read ends without .order(): awaiting the builder
  // resolves the membership rows.
  if (table === "brand_team_members") {
    builder.then = (resolve: (value: unknown) => unknown) => resolve(memberResult);
  }
  for (const method of ["select", "eq", "neq", "is", "not", "limit", "or", "in"]) {
    builder[method] = (...args: unknown[]) => {
      calls.push({ method, args });
      return builder;
    };
  }
  builder.order = (...args: unknown[]) => {
    calls.push({ method: "order", args });
    return Promise.resolve(table === "messages" ? messageResult : listResult);
  };
  return builder;
}
const fromMock = jest.fn((...args: unknown[]) => {
  calls.push({ method: "from", args });
  return chain(String(args[0] ?? ""));
});

jest.mock("../supabase", () => ({
  supabase: {
    rpc: (...args: unknown[]) => rpcMock(...args),
    functions: { invoke: (...args: unknown[]) => invokeMock(...args) },
    from: (...args: unknown[]) => fromMock(...args),
    storage: { from: (...args: unknown[]) => storageFromMock(...args) },
  },
}));

import {
  SupportSendError,
  createSupportTicket,
  getSupportProductStage,
  listOwnSupportTickets,
  sendSupportMessage,
  uploadSupportImage,
} from "../supportService";
import {
  MAX_SUPPORT_IMAGES,
  addSupportImages,
  buildHostCreateTicketArgs,
  buildSupportClientMeta,
  keepOwnTickets,
  parseSupportProductStage,
  supportComposerMode,
  supportProductBannerKeys,
  supportSystemLine,
  supportCopy,
  supportStatusBanner,
  type SupportPickedImage,
} from "../../components/support/supportRequestModel";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const REQUEST = "33333333-3333-4333-8333-333333333333";
const ROOT = path.resolve(__dirname, "../../..");

beforeEach(() => {
  rpcMock.mockReset();
  invokeMock.mockReset();
  uploadMock.mockReset();
  storageFromMock.mockClear();
  fromMock.mockClear();
  calls.length = 0;
  listResult = { data: [], error: null };
  memberResult = { data: [], error: null };
});

describe("#4382 Host new request", () => {
  test("create calls issue_4382_create_customer_ticket with p_app host and the whole form", async () => {
    rpcMock.mockResolvedValue({ data: REQUEST, error: null });
    const id = await createSupportTicket({
      clientRequestId: REQUEST,
      topic: "payouts",
      summary: "  Payout balance shows 0  ",
      details: " Since Friday my balance shows 0. ",
      attachmentIds: ["a1", "a2"],
      clientMeta: { app_version: "1.4.0", os: "ios", os_version: "18.1", device_model: "iPhone", source_screen: "account/support" },
      brandId: "brand-1",
    });
    expect(id).toBe(REQUEST);
    expect(rpcMock).toHaveBeenCalledWith("issue_4382_create_customer_ticket", {
      p_client_request_id: REQUEST,
      p_app: "host",
      p_topic: "payouts",
      p_subject: "Payout balance shows 0",
      p_message: "Since Friday my balance shows 0.",
      p_attachment_ids: ["a1", "a2"],
      p_client_meta: { app_version: "1.4.0", os: "ios", os_version: "18.1", device_model: "iPhone", source_screen: "account/support" },
      p_brand_id: "brand-1",
      p_visibility: "person",
    });
  });

  test("client_meta never carries a location or any other key", () => {
    const meta = buildSupportClientMeta({
      app_version: "1.4.0",
      os: "android",
      os_version: 34,
      device_model: "Pixel 8",
      source_screen: "account/support",
      latitude: 6.45,
      longitude: 3.39,
      location: "Lagos",
      device_os: "android",
    });
    expect(Object.keys(meta).sort()).toEqual(["app_version", "device_model", "os", "os_version", "source_screen"]);
    expect(meta.os_version).toBe("34");
    expect(JSON.stringify(meta)).not.toMatch(/lat|lon|location/i);
    expect(buildSupportClientMeta({ device_model: "unknown", os: "" })).toEqual({});
  });

  test("an unknown topic and a blank form never reach the server", async () => {
    expect(() =>
      buildHostCreateTicketArgs({
        clientRequestId: REQUEST,
        topic: "broken" as never,
        summary: "x",
        details: "y",
        attachmentIds: [],
        clientMeta: {},
        brandId: null,
      }),
    ).toThrow("invalid_topic");
    await expect(
      createSupportTicket({ clientRequestId: REQUEST, topic: "events", summary: "  ", details: "y", attachmentIds: [], clientMeta: {}, brandId: null }),
    ).rejects.toThrow();
    await expect(
      createSupportTicket({ clientRequestId: REQUEST, topic: "events", summary: "s", details: "  ", attachmentIds: [], clientMeta: {}, brandId: null }),
    ).rejects.toThrow();
    expect(rpcMock).not.toHaveBeenCalled();
  });

  test("a database refusal is thrown, never swallowed", async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: "not_brand_member" } });
    await expect(
      createSupportTicket({ clientRequestId: REQUEST, topic: "venue", summary: "s", details: "d", attachmentIds: [], clientMeta: {}, brandId: "b" }),
    ).rejects.toThrow("not_brand_member");
  });
});

describe("#4382 Host screenshots", () => {
  const image = (n: number, extra: Partial<SupportPickedImage> = {}): SupportPickedImage => ({
    uri: `file:///shot-${n}.jpg`,
    name: `shot-${n}.jpg`,
    mimeType: "image/jpeg",
    size: 1000,
    ...extra,
  });

  test("at most 10 images; over 10 MB and non-images are refused", () => {
    const nine = Array.from({ length: 9 }, (_, i) => image(i));
    const next = addSupportImages(nine, [image(9), image(10), image(11, { size: 11 * 1024 * 1024 }), image(12, { mimeType: "video/mp4", name: "clip.mp4" })]);
    expect(next.images).toHaveLength(MAX_SUPPORT_IMAGES);
    expect(next.refusals.sort()).toEqual(["too_large", "too_many", "wrong_type"]);
  });

  test("register then upload to the exact returned path in the private bucket", async () => {
    rpcMock.mockResolvedValue({
      data: { attachment_id: "att-1", bucket: "support-attachments", storage_path: `${REQUEST}/abc.png`, ticket_id: REQUEST, draft: true },
      error: null,
    });
    uploadMock.mockResolvedValue({ data: {}, error: null });
    const id = await uploadSupportImage(REQUEST, image(1, { mimeType: "image/png", name: "a.png", size: 2048, width: 100, height: 200 }));
    expect(id).toBe("att-1");
    expect(rpcMock).toHaveBeenCalledWith("issue_4382_register_support_attachment", {
      p_ticket_id: REQUEST,
      p_kind: "image",
      p_mime: "image/png",
      p_bytes: 2048,
      p_width: 100,
      p_height: 200,
      p_duration_ms: null,
      p_is_internal: false,
    });
    expect(storageFromMock).toHaveBeenCalledWith("support-attachments");
    expect(uploadMock.mock.calls[0][0]).toBe(`${REQUEST}/abc.png`);
    expect(uploadMock.mock.calls[0][2]).toEqual({ contentType: "image/png", upsert: false });
  });

  test("an oversized or wrong-type image is refused before it is registered", async () => {
    await expect(uploadSupportImage(REQUEST, image(1, { size: 10 * 1024 * 1024 + 1 }))).rejects.toThrow();
    await expect(uploadSupportImage(REQUEST, image(2, { mimeType: "application/pdf", name: "x.pdf" }))).rejects.toThrow();
    expect(rpcMock).not.toHaveBeenCalled();
  });
});

describe("#4382 My requests = mine, or my brands' brand-team tickets", () => {
  const MY_BRAND = "44444444-4444-4444-8444-444444444444";
  const OTHER_BRAND = "55555555-5555-4555-8555-555555555555";

  test("the server query asks only for mine or my brands' brand tickets, never internal", async () => {
    memberResult = { data: [{ brand_id: MY_BRAND }], error: null };
    listResult = {
      data: [
        { id: "t1", requester_user_id: ME, visibility: "person", brand_id: null },
        { id: "t2", requester_user_id: OTHER, visibility: "person", brand_id: MY_BRAND },
        { id: "t3", requester_user_id: ME, visibility: "internal", brand_id: null },
        { id: "t4", requester_user_id: null, visibility: "brand", brand_id: MY_BRAND },
        { id: "t5", requester_user_id: null, visibility: "brand", brand_id: OTHER_BRAND },
      ],
      error: null,
    };
    const rows = await listOwnSupportTickets(ME);
    expect(calls).toContainEqual({ method: "from", args: ["brand_team_members"] });
    expect(calls).toContainEqual({ method: "is", args: ["removed_at", null] });
    expect(calls).toContainEqual({
      method: "or",
      args: [`requester_user_id.eq.${ME},and(visibility.eq.brand,brand_id.in.(${MY_BRAND}))`],
    });
    expect(calls).toContainEqual({ method: "neq", args: ["visibility", "internal"] });
    // A staff-opened brand ticket (no requester) shows for a member; another
    // person's person ticket, another brand's ticket and internal never do.
    expect(rows.map((row) => row.id)).toEqual(["t1", "t4"]);
  });

  test("a host who is also staff and in no brand still sees only their own", async () => {
    memberResult = { data: [], error: null };
    listResult = {
      data: [
        { id: "t1", requester_user_id: ME, visibility: "person", brand_id: null },
        { id: "t6", requester_user_id: null, visibility: "brand", brand_id: OTHER_BRAND },
        { id: "t7", requester_user_id: OTHER, visibility: "person", brand_id: null },
      ],
      error: null,
    };
    const rows = await listOwnSupportTickets(ME);
    expect(calls).toContainEqual({ method: "or", args: [`requester_user_id.eq.${ME}`] });
    expect(rows.map((row) => row.id)).toEqual(["t1"]);
  });

  test("keepOwnTickets drops someone else's, other brands' and internal rows", () => {
    expect(
      keepOwnTickets(
        [
          { requester_user_id: ME, visibility: "brand", brand_id: OTHER_BRAND },
          { requester_user_id: null, visibility: "internal", brand_id: MY_BRAND },
          { requester_user_id: OTHER, visibility: "person", brand_id: MY_BRAND },
          { requester_user_id: null, visibility: "brand", brand_id: MY_BRAND },
          { requester_user_id: null, visibility: "brand", brand_id: OTHER_BRAND },
        ],
        ME,
        [MY_BRAND],
      ),
    ).toEqual([
      { requester_user_id: ME, visibility: "brand", brand_id: OTHER_BRAND },
      { requester_user_id: null, visibility: "brand", brand_id: MY_BRAND },
    ]);
  });

  test("#4931: only a dispute that needs an answer brings its messages, each its own", async () => {
    const row = (id: string, state: string | null) =>
      ({ id, conversation_id: `c-${id}`, requester_user_id: ME, visibility: "person", brand_id: null, dispute_proof: state && { state } });
    const said = (id: string) => ({ conversation_id: `c-${id}`, sender_id: ME, sender_role_snapshot: null, is_internal: false, created_at: id });
    listResult = { data: [row("a", "needs_answer"), row("b", null), row("c", "won"), row("d", "needs_answer")], error: null };
    messageResult = { data: [said("d"), said("a")], error: null };
    const rows = await listOwnSupportTickets(ME);
    expect(calls).toContainEqual({ method: "in", args: ["conversation_id", ["c-a", "c-d"]] });
    expect(rows.map((r) => r.dispute_messages)).toEqual([[said("a")], undefined, undefined, [said("d")]]);

    messageResult = { data: null, error: { message: "messages denied" } };
    await expect(listOwnSupportTickets(ME)).rejects.toThrow("messages denied");
    listResult = { data: [row("b", null)], error: null };
    calls.length = 0;
    await listOwnSupportTickets(ME);
    expect(calls).not.toContainEqual({ method: "from", args: ["messages"] });
  });

  test("a failed membership read throws (no silent empty list)", async () => {
    memberResult = { data: null, error: { message: "members denied" } };
    await expect(listOwnSupportTickets(ME)).rejects.toThrow("members denied");
  });

  test("a DB error throws (no silent empty list)", async () => {
    listResult = { data: null, error: { message: "rls denied" } };
    await expect(listOwnSupportTickets(ME)).rejects.toThrow("rls denied");
  });
});

describe("#4382 Host thread", () => {
  test("a closed request swaps the composer for Start a new request", () => {
    expect(supportComposerMode("closed")).toBe("start_new");
    for (const status of ["new", "open", "pending", "resolved"]) {
      expect(supportComposerMode(status)).toBe("composer");
    }
  });

  test("the banner follows status and shows only a future next update", () => {
    const now = Date.parse("2026-11-10T10:00:00Z");
    expect(supportStatusBanner({ status: "open", next_update_at: "2026-11-11T12:00:00Z" }, now)).toEqual({ kind: "waiting_mingla", nextUpdateAt: "2026-11-11T12:00:00Z" });
    // [TEST-MOD #4677 round 2] the banner follows who spoke last; "Waiting on you" is gone.
    expect(supportStatusBanner({ status: "pending", last_sender_kind: "staff", next_update_at: "2026-11-09T12:00:00Z" }, now)).toEqual({ kind: "mingla_replied", nextUpdateAt: null });
    expect(supportStatusBanner({ status: "resolved" }, now).kind).toBe("resolved");
    expect(supportStatusBanner({ status: "closed", next_update_at: "2026-11-11T12:00:00Z" }, now)).toEqual({ kind: "closed", nextUpdateAt: null });
  });

  test("send carries screenshots and the requester mode; images alone are allowed", async () => {
    invokeMock.mockResolvedValue({ data: { ok: true, message_id: "m1", status: "open", reopened: true }, error: null });
    const result = await sendSupportMessage("ticket-1", "  ", { attachmentIds: ["a1"] });
    expect(invokeMock).toHaveBeenCalledWith("support-send", {
      body: { ticketId: "ticket-1", content: "", actorMode: "requester", attachmentIds: ["a1"] },
    });
    expect(result).toEqual({ messageId: "m1", status: "open", reopened: true });
  });

  test("a requester can never send an internal note", async () => {
    invokeMock.mockResolvedValue({ data: { ok: true }, error: null });
    await sendSupportMessage("ticket-1", "hi", { isInternal: true });
    expect((invokeMock.mock.calls[0][1] as { body: Record<string, unknown> }).body.isInternal).toBeUndefined();
    await sendSupportMessage("ticket-1", "note", { actorMode: "staff", isInternal: true });
    expect((invokeMock.mock.calls[1][1] as { body: Record<string, unknown> }).body).toEqual({
      ticketId: "ticket-1", content: "note", actorMode: "staff", isInternal: true,
    });
  });

  test("a 409 from a closed request is a ticket_closed error", async () => {
    invokeMock.mockResolvedValue({
      data: null,
      error: {
        message: "Edge Function returned a non-2xx status code",
        context: { status: 409, json: async () => ({ error: "ticket_closed", message: "This request is closed." }) },
      },
    });
    const failure = sendSupportMessage("ticket-1", "hello").catch((err: unknown) => err);
    const err = await failure;
    expect(err).toBeInstanceOf(SupportSendError);
    expect((err as SupportSendError).code).toBe("ticket_closed");
  });

  test("a 409 for a file that never finished uploading is not a closed request", async () => {
    invokeMock.mockResolvedValue({
      data: null,
      error: {
        message: "Edge Function returned a non-2xx status code",
        context: { status: 409, json: async () => ({ error: "attachment_not_uploaded" }) },
      },
    });
    const err = await sendSupportMessage("ticket-1", "hello", { attachmentIds: ["a1"] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SupportSendError);
    expect((err as SupportSendError).code).toBe("failed");
    expect((err as SupportSendError).message).toBe(
      "A screenshot didn't finish uploading. Remove it, add it again and send.",
    );
    rpcMock.mockResolvedValueOnce({ data: null, error: { message: "attachment_not_uploaded" } });
    await expect(
      createSupportTicket({
        clientRequestId: REQUEST,
        topic: "payouts",
        summary: "Payout",
        details: "Zero balance",
        attachmentIds: ["a1"],
        brandId: null,
        clientMeta: {},
      } as never),
    ).rejects.toThrow("didn't finish uploading");
  });

  test("the thread renders images, internal notes and the closed state", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/components/support/SupportThreadCore.tsx"), "utf8");
    expect(src).toContain("supportComposerMode(ticket?.status)");
    expect(src).toContain('supportCopy("thread.start_new")');
    expect(src).toContain("SupportImageViewer");
    expect(src).toContain("message.is_internal");
    const inbox = fs.readFileSync(path.join(ROOT, "src/components/support/SupportInboxScreen.tsx"), "utf8");
    expect(inbox).toContain("?mode=staff");
  });

  test("every support copy key used resolves to English text", () => {
    const files = [
      "src/components/support/SupportThreadCore.tsx",
      "src/components/support/SupportTabPanel.tsx",
      "src/components/support/SupportNewRequestForm.tsx",
      "src/components/support/SupportMedia.tsx",
      "src/components/support/SupportInboxScreen.tsx",
    ];
    for (const file of files) {
      const src = fs.readFileSync(path.join(ROOT, file), "utf8");
      for (const match of src.matchAll(/supportCopy\("([a-z_.]+)"/g)) {
        expect(supportCopy(match[1])).not.toBe(match[1]);
      }
    }
    expect(supportCopy("form.images_hint", { max: 10 })).toBe("Optional. Up to 10 images, 10 MB each.");
  });
});

describe("#4382 Host Product banner", () => {
  test("reads the customer-safe stage RPC for this ticket", async () => {
    rpcMock.mockResolvedValueOnce({ data: { stage: "being_built", board_status_label: "In Progress" }, error: null });
    await expect(getSupportProductStage(REQUEST)).resolves.toBe("being_built");
    expect(rpcMock).toHaveBeenCalledWith("issue_4382_ticket_product_stage", { p_ticket_id: REQUEST });
  });

  test("no stage (shipped, told, stranger) means no banner; a failed read throws", async () => {
    rpcMock.mockResolvedValueOnce({ data: null, error: null });
    await expect(getSupportProductStage(REQUEST)).resolves.toBeNull();
    rpcMock.mockResolvedValueOnce({ data: null, error: { message: "permission denied" } });
    await expect(getSupportProductStage(REQUEST)).rejects.toThrow("permission denied");
    expect(parseSupportProductStage({ stage: "told" })).toBeNull();
    expect(parseSupportProductStage("being_built")).toBeNull();
    expect(parseSupportProductStage([])).toBeNull();
  });

  test("each stage has the approved wording", () => {
    const words = (stage: "passed_to_product" | "being_built" | "final_checks") => {
      const keys = supportProductBannerKeys(stage);
      return [supportCopy(keys.title), supportCopy(keys.body)];
    };
    expect(words("passed_to_product")).toEqual([
      "Passed to our product team",
      "This needs a change to the app. We'll tell you here when it's fixed.",
    ]);
    expect(words("being_built")).toEqual(["Product team: being built", "Updated automatically"]);
    expect(words("final_checks")).toEqual(["Product team: final checks", "Updated automatically"]);
  });

  test("the thread shows the Product banner and never lets it block the thread", () => {
    const core = fs.readFileSync(path.join(ROOT, "src/components/support/SupportThreadCore.tsx"), "utf8");
    expect(core).toContain("getSupportProductStage(ticket.id)");
    expect(core).toMatch(/productStage !== null && !isInternalTicket/);
    expect(core).toMatch(/catch \(err\) \{\s*console\.warn\("\[support\] reading the Product stage failed"/);
  });
});

describe("#4382 Host thread system lines", () => {
  test("a reopen shows as a centred system line, never as a Mingla bubble", () => {
    expect(supportSystemLine("Reopened automatically")).toBe("Reopened automatically");
    expect(supportSystemLine("  Mingla will update you by Friday.  ")).toBe("Mingla will update you by Friday.");
    const core = fs.readFileSync(path.join(ROOT, "src/components/support/SupportThreadCore.tsx"), "utf8");
    // #4734: a system line is its own row kind in the kit's rows, drawn as a centred line.
    expect(core).toContain('message.message_type === "system" ? "system"');
    expect(core).toContain("<kit.HostChatSystemLine text={supportSystemLine(message.content)} />");
    const service = fs.readFileSync(path.join(ROOT, "src/services/supportService.ts"), "utf8");
    expect(service).toContain("is_internal, message_type, sender_display_name_snapshot");
  });
});

describe("#4382 support code stays out of the eager web chunk", () => {
  // Expo hoists a module that two route chunks import statically into the
  // eager __common chunk; the support routes reach their screens only through
  // LazySupportScreens' one import() (bundle-baseline-movement, +1,024 B).
  const routes = ["app/account/support.tsx", "app/support/[ticketId].tsx", "app/support/inbox.tsx"];
  const heavy = /\/(supportService|supportRequestModel|SupportMedia|supportImagePicker|useSupportTickets|SupportTabPanel|SupportThread|SupportThreadCore|SupportInboxScreen|supportStaffService)["']/;

  test("no support route imports a support screen, service or model statically", () => {
    for (const route of routes) {
      const src = fs.readFileSync(path.join(ROOT, route), "utf8");
      const statics = [...src.matchAll(/^\s*import\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']/gms)].map((m) => m[1]);
      expect(statics.filter((spec) => heavy.test(`${spec}"`))).toEqual([]);
      // #4734 SC-18: /support/inbox only redirects to the team home's Support tab.
      if (route === "app/support/inbox.tsx") expect(src).toContain('<Redirect href={"/team?tab=support" as never} />');
      else expect(src).toContain("LazySupportScreens");
    }
  });

  test("the lazy boundary loads one support module with import()", () => {
    const lazy = fs.readFileSync(path.join(ROOT, "src/components/support/LazySupportScreens.tsx"), "utf8");
    expect(lazy).toContain('import("./supportScreens")');
    // #4734: the Host chat kit loads in the same step and is handed to the support screens.
    expect(lazy).toContain('Promise.all([import("./supportScreens"), import("../hostChat/kit")])');
    expect(lazy).toContain("module.installSupportChatKit(kit)");
    expect([...lazy.matchAll(/^\s*import\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']/gms)].map((m) => m[1]))
      .toEqual(["../ui/RetryableLazyBoundary"]);
    const screens = fs.readFileSync(path.join(ROOT, "src/components/support/supportScreens.ts"), "utf8");
    for (const name of ["SupportTabPanel", "SupportThread", "SupportInboxScreen"]) {
      expect(screens).toContain(`export { ${name} }`);
    }
  });
});

