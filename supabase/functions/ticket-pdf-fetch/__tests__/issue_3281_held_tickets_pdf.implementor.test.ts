// MINGLA-INVARIANT: I-3281-TICKET-PDF-HELD-ONLY | issue #3281 | the ticket PDF never shows the code of a ticket the buyer no longer holds
// issue #3281 — THE TICKET PDF SHOWS WHAT THE BUYER STILL HOLDS.
//
// Drives the real `ticket-pdf-fetch` handler over a fake backend, then opens
// the PDF behind the signed URL and reads its QR codes, names and dates. Bytes
// are never searched: the streams are compressed, so that would prove nothing.

import {
  assert,
  assertEquals,
  assertNotEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  decodePDFRawStream,
  PDFDocument,
  PDFName,
  PDFRawStream,
} from "https://esm.sh/pdf-lib@1.17.1";
import jsQR from "https://esm.sh/jsqr@1.4.0";
import {
  heldTicketsDate,
  heldTicketsPdfPath,
  isHeldTicket,
  type OrderTicketRow,
} from "../heldTickets.ts";

const URL_BASE = "https://example-test.supabase.co";
const BUYER = "11111111-1111-4111-8111-111111111111";
const ORDER = "22222222-2222-4222-8222-222222222222";
const EVENT = "33333333-3333-4333-8333-333333333333";
const FULL_PATH = `tickets/${ORDER}.d2347.pdf`;

const day = (n: number, hour = 18) => ({
  id: `44444444-4444-4444-8444-44444444440${n}`,
  start_at: `2026-08-2${n}T${hour}:00:00+00:00`,
  end_at: `2026-08-2${n}T${hour + 2}:00:00+00:00`,
  timezone: "UTC",
  override_title: null as string | null,
  override_location: null as string | null,
});

type Row = Record<string, unknown>;
const ticket = (code: string, over: Row = {}, days: Row[] = []): Row => ({
  id: `ticket-${code}`,
  qr_code: `qr:${code}`,
  status: "valid",
  transfer_state: "none",
  ticket_types: { name: `Pass ${code}` },
  ticket_event_dates: days.map((d) => ({ event_dates: d })),
  ...over,
});

interface World {
  order: Row | null;
  tickets: Row[];
  dates: Row[];
  storage: Map<string, Uint8Array>;
  calls: string[];
  fail: Set<string>;
  onTicketsRead?: () => void;
}
let world: World;

function reset(over: Partial<World> & { orderOver?: Row } = {}): World {
  const { orderOver, ...rest } = over;
  world = {
    order: {
      id: ORDER,
      buyer_user_id: BUYER,
      payment_status: "partial_refund",
      ticket_pdf_path: null,
      event_id: EVENT,
      buyer_name: "Ada Obi",
      event_date_id: null,
      booked_start_at: null,
      cancelled_at: null,
      ...orderOver,
    },
    tickets: [ticket("kept"), ticket("gone", { status: "refunded" })],
    dates: [{ ...day(2), is_master: true }],
    storage: new Map(),
    calls: [],
    fail: new Set(),
    ...rest,
  };
  return world;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** Like PostgREST: only the named columns come back, an unknown one is a 400. */
function project(row: Row, select: string): Row {
  const out: Row = {};
  let depth = 0, part = "";
  const parts: string[] = [];
  for (const c of select.replace(/\s/g, "")) {
    if (c === "," && depth === 0) {
      parts.push(part);
      part = "";
      continue;
    }
    depth += c === "(" ? 1 : c === ")" ? -1 : 0;
    part += c;
  }
  for (const column of [...parts, part]) {
    const [, name, inner] = column.match(/^(\w+)(?:!\w+)?(?:\((.*)\))?$/)!;
    if (!(name in row)) throw new Error(`column ${name} does not exist`);
    const value = row[name];
    out[name] = !inner || value === null
      ? value
      : Array.isArray(value)
      ? value.map((v) => project(v, inner))
      : project(value as Row, inner);
  }
  return out;
}

/** Every table read or write must be limited to this order or its event. */
const REQUIRED_FILTER: Record<string, [string, string]> = {
  orders: ["id", ORDER],
  tickets: ["order_id", ORDER],
  events: ["id", EVENT],
  event_dates: ["event_id", EVENT],
};

async function fakeFetch(
  input: Request | URL | string,
  init?: RequestInit,
): Promise<Response> {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.origin !== URL_BASE) return new Response("no logo", { status: 404 });
  const path = decodeURIComponent(url.pathname);
  if (path === "/auth/v1/user") {
    return req.headers.get("authorization") === "Bearer buyer"
      ? json({ id: BUYER, aud: "authenticated" })
      : req.headers.get("authorization") === "Bearer stranger"
      ? json({ id: ORDER, aud: "authenticated" })
      : json({ message: "bad token" }, 401);
  }
  const table = path.match(/^\/rest\/v1\/(\w+)$/)?.[1];
  if (table) {
    world.calls.push(`${req.method} ${table}`);
    if (world.fail.has(`${req.method} ${table}`)) {
      return json({ message: `${table} down` }, 400);
    }
    const [column, id] = REQUIRED_FILTER[table];
    if (url.searchParams.get(column) !== `eq.${id}`) {
      throw new Error(`${req.method} ${table} is not limited by ${column}`);
    }
    if (table === "orders" && req.method === "PATCH") {
      Object.assign(world.order!, await req.json());
      return new Response(null, { status: 204 });
    }
    const or = url.searchParams.get("or") ?? "";
    const oneDate = url.searchParams.get("id")?.replace("eq.", "");
    const master = url.searchParams.has("is_master") ||
      or.includes("is_master.eq.true");
    if (table === "event_dates" && world.fail.has(oneDate ? "one" : "master")) {
      return json({ message: "that date is down" }, 400);
    }
    const rows: Row[] = structuredClone(
      table === "orders"
        ? (world.order ? [world.order] : [])
        : table === "tickets"
        ? world.tickets
        : table === "events"
        ? [{
          id: EVENT,
          title: "Harmattan Night",
          timezone: "UTC",
          location_text: "Yaba",
          brands: { id: "b", name: "Harmattan Club" },
        }]
        : world.dates.filter((d) =>
          (master && d.is_master === true) || d.id === oneDate ||
          or.includes(`id.eq.${d.id}`)
        ),
    );
    if (table === "tickets") world.onTicketsRead?.();
    try {
      const select = url.searchParams.get("select") ?? "";
      return json(rows.map((row) => project(row, select)));
    } catch (err) {
      return json({ message: (err as Error).message }, 400);
    }
  }
  const sign = path.match(/^\/storage\/v1\/object\/sign\/ticket-pdfs\/(.+)$/)
    ?.[1];
  if (sign) {
    world.calls.push(`sign ${sign}`);
    if (world.fail.has("sign") || !world.storage.has(sign)) {
      return json({ statusCode: "404", error: "not_found" }, 400);
    }
    return json({ signedURL: `/object/sign/ticket-pdfs/${sign}?token=t` });
  }
  const put = path.match(/^\/storage\/v1\/object\/ticket-pdfs\/(.+)$/)?.[1];
  if (put) {
    world.calls.push(`upload ${put}`);
    if (world.fail.has("upload")) return json({ message: "full" }, 500);
    if (req.headers.get("x-upsert") !== "true") {
      return json({ statusCode: "409", error: "Duplicate" }, 400);
    }
    world.storage.set(put, new Uint8Array(await req.arrayBuffer()));
    return json({ Key: put });
  }
  throw new Error(`unexpected request ${req.method} ${req.url}`);
}

// The module calls `serve()` when it loads. A listener that never accepts lets
// it load without opening a port; the exported handler is called directly.
Deno.env.set("SUPABASE_URL", URL_BASE);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-service-key-not-real");
const realListen = Deno.listen;
// deno-lint-ignore no-explicit-any
(Deno as any).listen = () => ({
  addr: { transport: "tcp", hostname: "127.0.0.1", port: 0 },
  close() {},
  accept: () => new Promise<never>(() => {}),
});
const { handler } = await import("../index.ts");
// deno-lint-ignore no-explicit-any
(Deno as any).listen = realListen;

async function download(
  opts: { token?: string | null; body?: unknown } = {},
): Promise<{ status: number; body: Row }> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = fakeFetch as typeof fetch;
  try {
    const token = opts.token === undefined ? "buyer" : opts.token;
    const res = await handler(
      new Request("https://edge.test/ticket-pdf-fetch", {
        method: "POST",
        headers: token ? { authorization: `Bearer ${token}` } : {},
        body: JSON.stringify(opts.body ?? { orderId: ORDER }),
      }),
    );
    return { status: res.status, body: await res.json() };
  } finally {
    globalThis.fetch = realFetch;
  }
}

const signedPath = (body: Row): string =>
  decodeURIComponent(new URL(String(body.signedUrl)).pathname)
    .replace("/storage/v1/object/sign/ticket-pdfs/", "");

/** What a person sees on the PDF: every QR code, and the text page by page. */
async function readPdf(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  const codes: string[] = [];
  const text: string[] = [];
  for (const page of pdf.getPages()) {
    const contents = page.node.normalizedEntries().Contents;
    for (let i = 0; contents && i < contents.size(); i++) {
      // pdf-lib adds its own empty wrapper streams; only the stored one is raw.
      const part = contents.lookup(i);
      if (!(part instanceof PDFRawStream)) continue;
      const stream = new TextDecoder("latin1").decode(
        decodePDFRawStream(part).decode(),
      );
      for (const [, hex] of stream.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) {
        text.push(
          (hex.match(/../g) ?? []).map((h) =>
            String.fromCharCode(parseInt(h, 16))
          ).join(""),
        );
      }
    }
    const { XObject } = page.node.normalizedEntries();
    for (const key of XObject.keys()) {
      const image = XObject.lookup(key) as PDFRawStream;
      if (!(image instanceof PDFRawStream)) continue;
      const width = Number(String(image.dict.get(PDFName.of("Width"))));
      const height = Number(String(image.dict.get(PDFName.of("Height"))));
      const raw = decodePDFRawStream(image).decode();
      const channels = raw.length / (width * height);
      const rgba = new Uint8ClampedArray(width * height * 4);
      for (let p = 0; p < width * height; p++) {
        for (let c = 0; c < 3; c++) {
          rgba[p * 4 + c] = raw[p * channels + (channels >= 3 ? c : 0)];
        }
        rgba[p * 4 + 3] = 255;
      }
      const read = jsQR(rgba, width, height);
      if (read) codes.push(read.data);
    }
  }
  return { codes: codes.sort(), text: text.join("\n") };
}

/** Each page's text with the place it is drawn. */
async function textRows(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  return pdf.getPages().map((page) => {
    const rows: Array<{ x: number; y: number; text: string }> = [];
    const contents = page.node.normalizedEntries().Contents;
    for (let i = 0; contents && i < contents.size(); i++) {
      const part = contents.lookup(i);
      if (!(part instanceof PDFRawStream)) continue;
      const stream = new TextDecoder("latin1").decode(
        decodePDFRawStream(part).decode(),
      );
      for (
        const [, x, y, hex] of stream.matchAll(
          /1 0 0 1 ([\d.]+) ([\d.]+) Tm[^<]*<([0-9A-Fa-f]*)>\s*Tj/g,
        )
      ) {
        const text = (hex.match(/../g) ?? []).map((h) =>
          String.fromCharCode(parseInt(h, 16))
        ).join("");
        rows.push({ x: Number(x), y: Number(y), text });
      }
    }
    assert(rows.length > 0, "no text found on the page");
    return rows;
  });
}

async function downloadPdf() {
  const { status, body } = await download();
  assertEquals(status, 200, JSON.stringify(body));
  const path = signedPath(body);
  return { path, body, ...(await readPdf(world.storage.get(path)!)) };
}

const uploads = () => world.calls.filter((c) => c.startsWith("upload"));
const storageCalls = () =>
  world.calls.filter((c) => c.startsWith("upload") || c.startsWith("sign"));
const test = (name: string, fn: () => Promise<void> | void) =>
  Deno.test({ name, fn, sanitizeOps: false, sanitizeResources: false });

/** The purchase-time file: every code, refunded and claimed ones included. */
const PURCHASE_FILE = new TextEncoder().encode("purchase-time file");
const withPurchaseFile = () => ({
  storage: new Map([[FULL_PATH, PURCHASE_FILE]]),
});

test("guest refunded one of two tickets downloads only the ticket they kept", async () => {
  reset({ ...withPurchaseFile(), orderOver: { ticket_pdf_path: FULL_PATH } });
  const got = await downloadPdf();
  assertEquals(got.codes, ["qr:kept"]);
  assert(got.text.includes("Pass kept") && !got.text.includes("Pass gone"));
  assertNotEquals(got.path, FULL_PATH);
  assertEquals(got.body.filename, "tickets-22222222.pdf");
  assertEquals(world.order!.ticket_pdf_path, FULL_PATH, "pointer untouched");
  assert(!world.calls.includes("PATCH orders"));
  assertEquals(world.storage.get(FULL_PATH), PURCHASE_FILE);
});

test("downloading again reuses the file", async () => {
  reset();
  const first = await downloadPdf();
  const second = await downloadPdf();
  assertEquals(second.path, first.path);
  assertEquals(uploads().length, 1);
});

test("a second refund gets a new file with the tickets still held", async () => {
  reset({ tickets: [ticket("a"), ticket("b"), ticket("c", { status: "void" })] });
  const first = await downloadPdf();
  assertEquals(first.codes, ["qr:a", "qr:b"]);
  world.tickets[1].status = "refund_pending";
  const second = await downloadPdf();
  assertEquals(second.codes, ["qr:a"]);
  assertNotEquals(second.path, first.path);
});

test("guest refunded only an add-on keeps the file they had", async () => {
  reset({
    ...withPurchaseFile(),
    orderOver: { ticket_pdf_path: FULL_PATH },
    tickets: [ticket("a"), ticket("b", { status: "used" })],
  });
  const { status, body } = await download();
  assertEquals([status, signedPath(body)], [200, FULL_PATH]);
  assertEquals(uploads(), []);
});

for (const [kept, other] of [[1, 2], [2, 1]]) {
  test(`guest who kept day ${kept} of two sees only that day`, async () => {
    reset({
      // The order's own date is the refunded day: it must not be named.
      orderOver: { event_date_id: day(other).id },
      tickets: [
        ticket("kept", {}, [day(kept)]),
        ticket("gone", { status: "refunded" }, [day(other)]),
      ],
      dates: [{ ...day(1), is_master: true }, { ...day(2), is_master: false }],
    });
    const { text } = await downloadPdf();
    assert(text.includes(`2${kept} Aug`), text);
    assert(!text.includes(`2${other} Aug`), text);
  });
}

test("guest who kept the first and last of three days is not told the middle one", async () => {
  reset({
    tickets: [
      ticket("one", {}, [day(1)]),
      ticket("two", { status: "refunded" }, [day(2)]),
      ticket("three", {}, [day(3)]),
    ],
  });
  const { text } = await downloadPdf();
  // Two lines, one per day. "21 Aug to 23 Aug" on one line would claim the 22nd.
  const dated = text.split("\n").filter((line) => line.includes("Aug"));
  assert(dated.some((l) => l.includes("21 Aug") && !l.includes("23 Aug")), text);
  assert(dated.some((l) => l.includes("23 Aug") && !l.includes("21 Aug")), text);
  assert(!text.includes("22 Aug"), text);
});

test("the order's own date is named when no ticket carries a day", async () => {
  reset({
    orderOver: { event_date_id: day(3).id },
    dates: [{ ...day(1), is_master: true }, { ...day(3), is_master: false }],
  });
  const { text } = await downloadPdf();
  assert(text.includes("23 Aug") && !text.includes("21 Aug"), text);
});

// The full file and the held-tickets file each resolve the date themselves.
for (const payment_status of ["paid", "partial_refund"]) {
  test(`a ${payment_status} order names the date and start time the guest booked`, async () => {
    const booked = {
      payment_status,
      event_date_id: day(3).id,
      booked_start_at: null as string | null,
    };
    const over = {
      tickets: payment_status === "paid"
        ? [ticket("a")]
        : [ticket("a"), ticket("b", { status: "refunded" })],
      dates: [{ ...day(1), is_master: true }, { ...day(3), is_master: false }],
    };
    reset({ ...over, orderOver: booked });
    const plain = await downloadPdf();
    assert(plain.text.includes("23 Aug"), plain.text);
    assert(!plain.text.includes("21 Aug"), plain.text);
    assert(!plain.text.includes("7:15"), plain.text);
    booked.booked_start_at = "2026-08-23T19:15:00+00:00";
    reset({ ...over, orderOver: booked });
    const timed = await downloadPdf();
    assert(/7:15|19:15/.test(timed.text), timed.text);
  });
}

test("a ticket for every day is not given a refunded one-day ticket's date", async () => {
  reset({
    orderOver: { event_date_id: day(3).id },
    tickets: [
      ticket("all"),
      ticket("one", { status: "refunded" }, [day(3)]),
    ],
    dates: [{ ...day(1), is_master: true }, { ...day(3), is_master: false }],
  });
  const { text } = await downloadPdf();
  assert(text.includes("21 Aug") && !text.includes("23 Aug"), text);
});

test("a host moving the date gives the guest a file with the new time", async () => {
  reset();
  const before = await downloadPdf();
  world.dates = [{ ...day(4), is_master: true }];
  const after = await downloadPdf();
  assertNotEquals(after.path, before.path);
  assert(after.text.includes("24 Aug") && !after.text.includes("22 Aug"));
});

test("a failed date read is an error and stores nothing, then works", async () => {
  reset({ orderOver: { event_date_id: day(2).id } });
  world.fail.add("GET event_dates");
  assertEquals((await download()).status, 500);
  assertEquals(storageCalls(), []);
  world.fail.clear();
  assertEquals((await downloadPdf()).codes, ["qr:kept"]);
});

test("a failed date read never stores a wrong day when every ticket is held", async () => {
  // An add-on-only refund whose file is missing. The master is the wrong day.
  const dates = [{ ...day(1), is_master: true }, { ...day(3), is_master: false }];
  for (const event_date_id of [day(3).id, null]) {
    reset({ orderOver: { event_date_id }, tickets: [ticket("a")], dates });
    world.fail.add("GET event_dates");
    const { status, body } = await download();
    assertEquals([status, body.error], [500, "render_failed"]);
    assertEquals(uploads(), []);
    assertEquals(world.order!.ticket_pdf_path, null);
    world.fail.clear();
    const { text } = await downloadPdf();
    assert(text.includes(event_date_id ? "23 Aug" : "21 Aug"), text);
  }
  // Only the order's own date fails: the master must not stand in for it.
  for (const booked_start_at of ["2026-08-23T19:15:00+00:00", null]) {
    reset({
      orderOver: { event_date_id: day(3).id, booked_start_at },
      tickets: [ticket("a")],
      dates,
    });
    world.fail.add("one");
    assertEquals((await download()).status, 500);
    assertEquals(uploads(), []);
  }
  // Only the master fails: an order with its own date does not need it.
  world.fail = new Set(["master"]);
  assert((await downloadPdf()).text.includes("23 Aug"));

  // Ticket days come from the one checked read, so a later failing read of the
  // tickets cannot swap in the order's own date.
  reset({
    orderOver: { event_date_id: day(3).id },
    tickets: [ticket("a", {}, [day(2)])],
    dates,
  });
  world.onTicketsRead = () => world.fail.add("GET tickets");
  const { text } = await downloadPdf();
  assert(text.includes("22 Aug") && !text.includes("23 Aug"), text);
});

test("a paid guest with two separate days sees both, and none in between", async () => {
  reset({
    orderOver: { payment_status: "paid" },
    tickets: [ticket("a", {}, [day(1)]), ticket("b", {}, [day(5)])],
  });
  const { path, text } = await downloadPdf();
  assertEquals(path, FULL_PATH);
  const dated = text.split("\n").filter((line) => line.includes("Aug"));
  assert(dated.some((l) => l.includes("21 Aug") && !l.includes("25 Aug")), text);
  assert(dated.some((l) => l.includes("25 Aug") && !l.includes("21 Aug")), text);
});

test("a paid guest's own start time is named on their ticket's day", async () => {
  reset({
    orderOver: {
      payment_status: "paid",
      booked_start_at: "2026-08-22T19:15:00+00:00",
    },
    tickets: [ticket("a", {}, [day(2)])],
  });
  const { text } = await downloadPdf();
  assert(text.includes("22 Aug") && /7:15|19:15/.test(text), text);
});

test("a guest with one day at another venue is sent to that venue", async () => {
  const moved = {
    ...day(3),
    override_title: "Closing Night",
    override_location: "Lekki Hall",
  };
  const dates = [{ ...day(1), is_master: true }, { ...moved, is_master: false }];
  const gone = ticket("gone", { status: "refunded" });
  for (const booked_start_at of [null, "2026-08-23T19:15:00+00:00"]) {
    for (const extra of [[], [gone]]) {
      // The day is on the ticket, or only on the order.
      for (const onTicket of [true, false]) {
        reset({
          orderOver: { event_date_id: moved.id, booked_start_at },
          tickets: [ticket("a", {}, onTicket ? [moved] : []), ...extra],
          dates,
        });
        const { text } = await downloadPdf();
        assert(text.includes("Lekki Hall") && !text.includes("Yaba"), text);
        assert(text.includes("Closing Night"), text);
        assert(text.includes("23 Aug"), text);
        assertEquals(/7:15|19:15/.test(text), booked_start_at !== null, text);
      }
    }
  }
});

test("a booked start with no date of its own is still named", async () => {
  reset({
    orderOver: { booked_start_at: "2026-08-25T19:15:00+00:00" },
    tickets: [ticket("a")],
  });
  assert((await downloadPdf()).text.includes("25 Aug"));
});

test("a guest who kept many dates sees every one, clear of the QR code", async () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      ...day(1),
      id: `date-${i}`,
      start_at: new Date(Date.UTC(2026, 7, 1 + i, 18)).toISOString(),
      end_at: new Date(Date.UTC(2026, 7, 1 + i, 20)).toISOString(),
      override_location: `Hall ${i + 1}.`,
    }));
  const kept = many(24);
  reset({
    tickets: [
      ticket("a", {}, kept),
      ticket("b", {}, kept.slice(0, 1)),
      ticket("gone", { status: "refunded" }),
    ],
  });
  const got = await downloadPdf();
  assertEquals(got.codes, ["qr:a", "qr:b"]);
  for (let i = 1; i <= 24; i++) assert(got.text.includes(`Hall ${i}.`), `${i}`);

  // QR codes sit at y 200 to 440 on a ticket page; no text may be drawn there.
  // The lists on both sides of the limit, and one long enough for more pages.
  for (const count of [2, 4, 5, 24, 60]) {
    reset({
      tickets: [
        ticket("a", {}, many(count)),
        ticket("gone", { status: "refunded" }),
      ],
    });
    const { path } = await downloadPdf();
    const pages = await textRows(world.storage.get(path)!);
    const all = pages.flat();
    assertEquals(
      all.filter((r) => /Hall \d+\./.test(r.text)).length,
      count,
      `${count} dates`,
    );
    assert(pages[0].every((r) => r.y < 200 || r.y > 443), `${count} dates`);
    for (const rows of pages) {
      assert(rows.every((r) => r.y > 40), `${count} dates run off the page`);
      const ys = rows.filter((r) => r.x === 32).map((r) => r.y);
      assertEquals(new Set(ys).size, ys.length, "two lines on one row");
    }
  }
});

test("a sent ticket a friend claimed is left out, on a paid order too", async () => {
  reset({
    ...withPurchaseFile(),
    orderOver: { payment_status: "paid", ticket_pdf_path: FULL_PATH },
    tickets: [
      ticket("mine"),
      ticket("friend-new", { transfer_state: "claimed" }),
    ],
  });
  assertEquals((await downloadPdf()).codes, ["qr:mine"]);
});

test("a friend claiming mid-download never puts their code in the file", async () => {
  // Once with no stored file, once with a pointer whose file is missing.
  for (const ticket_pdf_path of [null, FULL_PATH]) {
    reset({
      orderOver: { payment_status: "paid", ticket_pdf_path },
      tickets: [ticket("mine"), ticket("sent", { transfer_state: "offered" })],
    });
    world.onTicketsRead = () => {
      world.tickets[1] = ticket("friend-new", { transfer_state: "claimed" });
    };
    const got = await downloadPdf();
    assertEquals(got.codes, ["qr:mine", "qr:sent"]);
  }
});

test("a failed upload or signing is an error, never the full file", async () => {
  for (const failure of ["upload", "sign"]) {
    reset({ ...withPurchaseFile(), orderOver: { ticket_pdf_path: FULL_PATH } });
    world.fail.add(failure);
    const { status, body } = await download();
    assertEquals([status, body.error], [500, "render_failed"]);
    assert(!world.calls.includes(`sign ${FULL_PATH}`));
  }
});

test("a guest who holds nothing any more is told the ticket is gone", async () => {
  const none = [ticket("a", { status: "refund_pending" })];
  const cases: Array<[Row, Row[]]> = [
    [{ payment_status: "partial_refund" }, none],
    [{ payment_status: "paid" }, none],
    [{ payment_status: "refunded" }, [ticket("a")]],
    [{ payment_status: "cancelled" }, [ticket("a")]],
    [{ payment_status: "paid", cancelled_at: "2026-08-01" }, [ticket("a")]],
    [{ cancelled_at: "2026-08-01" }, [ticket("a"), none[0]]],
  ];
  for (const [orderOver, tickets] of cases) {
    reset({ orderOver, tickets });
    const { status, body } = await download();
    assertEquals([status, body.error], [410, "gone"], JSON.stringify(orderOver));
    assertEquals(storageCalls(), []);
  }
});

test("every other refusal keeps its own answer and touches no file", async () => {
  const refused = async (want: [number, string], opts = {}) => {
    const { status, body } = await download(opts);
    assertEquals([status, body.error], want);
    assertEquals(storageCalls(), []);
  };
  reset();
  await refused([401, "unauthorized"], { token: null });
  await refused([400, "bad_request"], { body: { orderId: "nope" } });
  await refused([403, "forbidden"], { token: "stranger" });
  reset({ orderOver: { payment_status: "pending" } });
  await refused([409, "not_paid"]);
  reset({ orderOver: { payment_status: "failed" } });
  await refused([409, "not_paid"]);
  reset({ order: null });
  await refused([404, "not_found"]);
  reset({ tickets: [] });
  await refused([500, "render_failed"]);
  reset();
  world.fail.add("GET tickets");
  await refused([500, "render_failed"]);
});

test("a paid order with every ticket held works as before", async () => {
  const tickets = [ticket("a"), ticket("b")];
  // No file yet: rendered once, and the order remembers it.
  reset({ orderOver: { payment_status: "paid" }, tickets });
  const first = await downloadPdf();
  assertEquals([first.path, first.codes], [FULL_PATH, ["qr:a", "qr:b"]]);
  assert(first.text.includes("22 Aug"), first.text);
  assertEquals(world.order!.ticket_pdf_path, FULL_PATH);
  await downloadPdf();
  assertEquals(uploads().length, 1);

  // An old file of a one-day order is served as it is...
  const old = `tickets/${ORDER}.pdf`;
  const storage = new Map([[old, PURCHASE_FILE]]);
  const orderOver = { payment_status: "paid", ticket_pdf_path: old };
  reset({ orderOver, tickets, storage: new Map(storage) });
  assertEquals(signedPath((await download()).body), old);
  // ...and one whose tickets have days is made again (issue #2347).
  reset({
    orderOver,
    tickets: [ticket("a", {}, [day(2)])],
    storage: new Map(storage),
  });
  const again = await downloadPdf();
  assertEquals(again.path, FULL_PATH);
  assert(again.text.includes("22 Aug"));
});

test("only valid or used tickets that nobody claimed are held", () => {
  const held = (status: string, transfer_state = "none") =>
    isHeldTicket({ status, transfer_state });
  assert(held("valid") && held("used") && held("valid", "offered"));
  for (const s of ["void", "refunded", "refund_pending", "transferred"]) {
    assert(!held(s), s);
  }
  assert(!held("valid", "claimed") && !held("used", "claimed"));
});

test("an open-daily guest's own start time is kept", () => {
  const row = ticket("a", {}, [day(2)]) as unknown as OrderTicketRow;
  const { occurrence } = heldTicketsDate({
    held: [row],
    all: [row],
    eventDates: [],
    orderEventDateId: null,
    orderBookedStartAt: "2026-08-22T19:30:00+00:00",
  });
  assertEquals(occurrence?.start_at, "2026-08-22T19:30:00+00:00");
  assertEquals(occurrence?.end_at, day(2).end_at);
});

test("the file name follows what is printed", async () => {
  const a = await heldTicketsPdfPath(ORDER, { qr: "a" });
  assertEquals(a, await heldTicketsPdfPath(ORDER, { qr: "a" }));
  assertNotEquals(a, await heldTicketsPdfPath(ORDER, { qr: "b" }));
  assert(/^tickets\/[0-9a-f-]{36}\.[0-9a-f]{32}\.d2347\.pdf$/.test(a), a);
});
