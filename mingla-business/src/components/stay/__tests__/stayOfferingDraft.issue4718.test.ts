/**
 * #4718 — the rules that decide whether a host's Room / Place work survives.
 * Pure, so they run in the REQUIRED `mingla-business jest suite`.
 */
import {
  STAY_DRAFT_MAX_AGE_MS,
  STAY_DRAFT_MAX_COUNT,
  STAY_DRAFT_QUIET_RESTORE_MS,
  STAY_PENDING_LIMITS,
  STAY_TEXT_LIMITS,
  emptyStayPendingText,
  parseStayOfferingDraftFields,
  parseStayPendingText,
  stayCommitPendingAmenity,
  stayAmenityCapCopy,
  resolveStayDraftRestore,
  stayBulkNamesStillToCreate,
  stayCharCount,
  stayCharCounter,
  stayDraftAnnounceRestore,
  stayDraftKeysToPrune,
  stayDraftLengthProblems,
  stayDraftWriteDecision,
  stayLengthProblemCopy,
  stayOfferingDraftKey,
  stayPendingSignature,
  type StayOfferingDraftFields,
  type StayPendingText,
} from "../stayOfferingDraft";
import { CHIP_MAX_LENGTH } from "../../ui/ChipInput";
import { STAY_OFFERING_DRAFT_KEY_PREFIX } from "../../../utils/stayOfferingDraftStorageKey";

const NOW = 1_800_000_000_000;

const fields = (over: Partial<StayOfferingDraftFields> = {}): StayOfferingDraftFields => ({
  kind: "room",
  bulk: false,
  name: "Ocean-view double",
  bulkNames: [],
  description: "A long description the host typed.",
  quantity: "3",
  capacity: "10",
  maxGuests: "2",
  price: "120",
  feeLabel: "Resort fee",
  feeAmount: "10",
  policy: "Free cancellation until 48 hours before arrival",
  noShowPercent: "0",
  amenities: ["Wi-Fi", "bed, sofa and desk"],
  unitNames: ["101", "102"],
  confirmationMode: "request",
  namedUnits: true,
  sharedCapacity: false,
  overnightOnly: false,
  media: [{ storageObjectId: "obj-1", isCover: true, altText: "Room photo 1" }],
  pending: emptyStayPendingText(),
  ...over,
});

const stored = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  savedAt: NOW - 60_000,
  baseVersion: null,
  currencyCode: "GBP",
  fields: fields(),
  ...over,
});

describe("#4718 draft key", () => {
  it("is one key per venue and room, prefixed so sign-out can find them all", () => {
    expect(stayOfferingDraftKey("venue-1", null)).toBe(
      `${STAY_OFFERING_DRAFT_KEY_PREFIX}venue-1:new`,
    );
    expect(stayOfferingDraftKey("venue-1", "offering-9")).toBe(
      `${STAY_OFFERING_DRAFT_KEY_PREFIX}venue-1:offering-9`,
    );
    expect(stayOfferingDraftKey("venue-1", null)).not.toBe(
      stayOfferingDraftKey("venue-2", null),
    );
  });
});

describe("#4718 restore decision", () => {
  const resolve = (s: unknown, currentVersion: number | null = null, currencyCode: string | null = "GBP") =>
    resolveStayDraftRestore({ stored: s, now: NOW, currentVersion, currencyCode });

  it("is not stale when only the host's own writes moved the room on", () => {
    const draft = stored({ baseVersion: 6 });
    const own = (from: number | null, to: number | null) => from === 6 && to === 7;
    expect(
      resolveStayDraftRestore({ stored: draft, now: NOW, currentVersion: 7, currencyCode: "GBP", ownRun: own }).kind,
    ).toBe("restore");
    // Anyone else's version in between: stale, as without the log.
    expect(
      resolveStayDraftRestore({ stored: draft, now: NOW, currentVersion: 8, currencyCode: "GBP", ownRun: own }).kind,
    ).toBe("stale");
    expect(resolve(draft, 7).kind).toBe("stale");
  });

  it("restores a fresh draft for a new room exactly as typed", () => {
    const result = resolve(stored());
    expect(result).toEqual({
      kind: "restore",
      moneyDropped: false,
      draft: { savedAt: NOW - 60_000, baseVersion: null, currencyCode: "GBP", fields: fields() },
    });
  });

  it("restores a saved room's draft only at the same version", () => {
    expect(resolve(stored({ baseVersion: 7 }), 7).kind).toBe("restore");
    expect(resolve(stored({ baseVersion: 7 }), 8)).toEqual({ kind: "stale" });
    expect(resolve(stored({ baseVersion: 8 }), 7)).toEqual({ kind: "stale" });
  });

  it("never crosses a new-room draft with a saved room, either way", () => {
    expect(resolve(stored({ baseVersion: null }), 3)).toEqual({ kind: "none" });
    expect(resolve(stored({ baseVersion: 3 }), null)).toEqual({ kind: "none" });
  });

  it("keeps a draft up to exactly 30 days, not a millisecond more", () => {
    expect(resolve(stored({ savedAt: NOW - STAY_DRAFT_MAX_AGE_MS })).kind).toBe("restore");
    expect(resolve(stored({ savedAt: NOW - STAY_DRAFT_MAX_AGE_MS - 1 }))).toEqual({ kind: "none" });
  });

  it("tolerates a minute of clock skew, not more", () => {
    expect(resolve(stored({ savedAt: NOW + 60_000 })).kind).toBe("restore");
    expect(resolve(stored({ savedAt: NOW + 60_001 }))).toEqual({ kind: "none" });
  });

  it.each([NaN, Infinity, "yesterday", null, undefined])(
    "drops a draft whose savedAt is %p",
    (savedAt) => {
      expect(resolve(stored({ savedAt }))).toEqual({ kind: "none" });
    },
  );

  it.each([1.5, "7", {}, undefined])("drops a draft whose baseVersion is %p", (baseVersion) => {
    expect(resolve(stored({ baseVersion }), 7)).toEqual({ kind: "none" });
  });

  it.each([null, undefined, 42, "text", [], true])("ignores a stored value of %p", (value) => {
    expect(resolve(value)).toEqual({ kind: "none" });
  });

  it("drops a draft whose currency is not a string", () => {
    expect(resolve(stored({ currencyCode: 12 }))).toEqual({ kind: "none" });
  });

  it("drops typed money when the brand's currency changed, keeping everything else", () => {
    const result = resolve(stored({ currencyCode: "GBP" }), null, "NGN");
    expect(result.kind).toBe("restore");
    if (result.kind !== "restore") return;
    expect(result.moneyDropped).toBe(true);
    expect(result.draft.fields).toEqual(fields({ price: "", feeAmount: "" }));
  });

  it("keeps typed money while the brand's currency is still loading", () => {
    const result = resolve(stored({ currencyCode: "GBP" }), null, null);
    expect(result.kind === "restore" && result.moneyDropped).toBe(false);
    expect(result.kind === "restore" && result.draft.fields.price).toBe("120");
  });

  it("keeps money typed before the currency was known once it is known", () => {
    // A draft written while the currency query loaded has no currency; it is
    // only dropped on a KNOWN different currency.
    const result = resolve(stored({ currencyCode: null }), null, "GBP");
    expect(result.kind === "restore" && result.moneyDropped).toBe(false);
    expect(result.kind === "restore" && result.draft.fields.price).toBe("120");
  });

  it("drops nothing when no money was typed, whatever the currency", () => {
    const noMoney = resolve(
      stored({ currencyCode: "GBP", fields: fields({ price: "", feeAmount: " " }) }),
      null,
      "NGN",
    );
    expect(noMoney.kind === "restore" && noMoney.moneyDropped).toBe(false);
  });
});

describe("#4718 stored fields are read all or nothing", () => {
  // `pending` (half-typed text) is the one lenient part: a missing or malformed
  // one restores as nothing pending, never drops the draft. Its own block
  // below covers that.
  const keys = (Object.keys(fields()) as (keyof StayOfferingDraftFields)[]).filter(
    (key) => key !== "pending",
  );

  it("reads a complete draft and strips unknown photo keys", () => {
    const parsed = parseStayOfferingDraftFields({
      ...fields(),
      media: [{ storageObjectId: "obj-1", isCover: true, url: "file:///secret", extra: 1 }],
    });
    expect(parsed?.media).toEqual([{ storageObjectId: "obj-1", isCover: true }]);
  });

  it.each(keys)("rejects the whole draft when %s is missing", (key) => {
    const draft: Record<string, unknown> = { ...fields() };
    delete draft[key];
    expect(parseStayOfferingDraftFields(draft)).toBeNull();
  });

  it.each(keys)("rejects the whole draft when %s has the wrong type", (key) => {
    const draft: Record<string, unknown> = { ...fields(), [key]: { wrong: true } };
    expect(parseStayOfferingDraftFields(draft)).toBeNull();
  });

  it("rejects an unknown kind or booking mode", () => {
    expect(parseStayOfferingDraftFields({ ...fields(), kind: "suite" })).toBeNull();
    expect(parseStayOfferingDraftFields({ ...fields(), confirmationMode: "auto" })).toBeNull();
  });

  it("rejects lists holding anything but text", () => {
    expect(parseStayOfferingDraftFields({ ...fields(), amenities: ["Wi-Fi", 3] })).toBeNull();
  });

  it("rejects more than 20 photos, or a photo with no storage id", () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ storageObjectId: `obj-${i}` }));
    expect(parseStayOfferingDraftFields({ ...fields(), media: many })).toBeNull();
    expect(parseStayOfferingDraftFields({ ...fields(), media: many.slice(0, 20) })?.media).toHaveLength(20);
    expect(parseStayOfferingDraftFields({ ...fields(), media: [{ storageObjectId: "" }] })).toBeNull();
    expect(parseStayOfferingDraftFields({ ...fields(), media: [null] })).toBeNull();
  });

  it("does not share arrays with the stored object", () => {
    const source = fields();
    const parsed = parseStayOfferingDraftFields(source);
    expect(parsed?.amenities).not.toBe(source.amenities);
  });
});

describe("#4718 pruning", () => {
  it("keeps the newest 20, drops the rest", () => {
    const entries = Array.from({ length: 21 }, (_, i) => ({ key: `k${i}`, savedAt: NOW - i }));
    expect(stayDraftKeysToPrune(entries, NOW)).toEqual(["k20"]);
    expect(STAY_DRAFT_MAX_COUNT).toBe(20);
  });

  it("drops expired and unreadable drafts", () => {
    expect(
      stayDraftKeysToPrune(
        [
          { key: "fresh", savedAt: NOW },
          { key: "old", savedAt: NOW - STAY_DRAFT_MAX_AGE_MS - 1 },
          { key: "garbage", savedAt: null },
        ],
        NOW,
      ).sort(),
    ).toEqual(["garbage", "old"]);
  });

  it("prunes nothing when there is nothing", () => {
    expect(stayDraftKeysToPrune([], NOW)).toEqual([]);
  });
});

describe("#4718 bulk create that partly failed", () => {
  const names = ["Cabana 1", "Cabana 2", "Cabana 3"];

  it("keeps only the names that failed, by request index", () => {
    expect(
      stayBulkNamesStillToCreate(names, [
        { item_index: 0, status: "succeeded" },
        { item_index: 1, status: "failed" },
        { item_index: 2, status: "succeeded" },
      ]),
    ).toEqual(["Cabana 2"]);
  });

  it("keeps every name when the response cannot be read item by item", () => {
    expect(stayBulkNamesStillToCreate(names, [])).toEqual(names);
    expect(stayBulkNamesStillToCreate(names, null)).toEqual(names);
    expect(stayBulkNamesStillToCreate(names, undefined)).toEqual(names);
    expect(stayBulkNamesStillToCreate(names, [null, 3, "x"])).toEqual(names);
    expect(
      stayBulkNamesStillToCreate(names, [{ item_index: "0", status: "succeeded" }]),
    ).toEqual(names);
  });

  it("keeps nothing when everything was created", () => {
    expect(
      stayBulkNamesStillToCreate(
        names,
        names.map((_, item_index) => ({ item_index, status: "succeeded" })),
      ),
    ).toEqual([]);
  });
});

describe("#4718 text limits, counted the way Postgres counts", () => {
  const base = {
    bulk: false,
    name: "Suite",
    bulkNames: [] as string[],
    description: "",
    feeLabel: "",
    unitNames: [] as string[],
    sendsFeeLabel: true,
    sendsUnitNames: true,
  };

  it("matches the database's CHECK constraints", () => {
    expect(STAY_TEXT_LIMITS).toEqual({ name: 120, description: 5000, feeLabel: 80, unitName: 120 });
  });

  it("counts code points, not UTF-16 units", () => {
    expect(stayCharCount("😀")).toBe(1);
    expect("😀".length).toBe(2);
    // A family emoji is five code points joined, and Postgres counts five.
    expect(stayCharCount("👨‍👩‍👧")).toBe(5);
  });

  it("accepts exactly each limit and refuses one more", () => {
    expect(stayDraftLengthProblems({ ...base, name: "a".repeat(120) })).toEqual([]);
    expect(stayDraftLengthProblems({ ...base, name: "a".repeat(121) })).toEqual([{ field: "name", over: 1 }]);
    expect(stayDraftLengthProblems({ ...base, description: "a".repeat(5000) })).toEqual([]);
    expect(stayDraftLengthProblems({ ...base, description: "a".repeat(5001) })).toEqual([
      { field: "description", over: 1 },
    ]);
    expect(stayDraftLengthProblems({ ...base, feeLabel: "a".repeat(80) })).toEqual([]);
    expect(stayDraftLengthProblems({ ...base, feeLabel: "a".repeat(81) })).toEqual([{ field: "feeLabel", over: 1 }]);
  });

  it("does not call 5,000 emoji too long, and does call 5,001", () => {
    expect(stayDraftLengthProblems({ ...base, description: "😀".repeat(5000) })).toEqual([]);
    expect(stayDraftLengthProblems({ ...base, description: "😀".repeat(5001) })).toEqual([
      { field: "description", over: 1 },
    ]);
  });

  it("trims like the save does, so trailing whitespace never counts", () => {
    expect(stayDraftLengthProblems({ ...base, description: `${"a".repeat(5000)}\n\n  ` })).toEqual([]);
    expect(stayDraftLengthProblems({ ...base, name: `  ${"a".repeat(120)} ` })).toEqual([]);
  });

  it("checks the bulk names instead of the single name in bulk mode", () => {
    const long = "b".repeat(125);
    expect(
      stayDraftLengthProblems({ ...base, bulk: true, name: "a".repeat(500), bulkNames: ["ok", long] }),
    ).toEqual([{ field: "bulkName", value: long, over: 5 }]);
  });

  it("checks the fee label and room names only when the save sends them", () => {
    const tooLong = { ...base, feeLabel: "f".repeat(81), unitNames: ["r".repeat(121)] };
    expect(stayDraftLengthProblems({ ...tooLong, sendsFeeLabel: false, sendsUnitNames: false })).toEqual([]);
    expect(stayDraftLengthProblems(tooLong).map((p) => p.field)).toEqual(["feeLabel", "unitName"]);
  });

  it("says exactly how much to cut", () => {
    expect(stayLengthProblemCopy({ field: "description", over: 312 })).toBe(
      "The description is 312 characters too long. Keep it to 5,000 characters.",
    );
    expect(stayLengthProblemCopy({ field: "name", over: 1 })).toBe(
      "The name is 1 character too long. Keep it to 120 characters.",
    );
    expect(stayLengthProblemCopy({ field: "feeLabel", over: 2 })).toContain("80 characters");
  });

  it("quotes a long name without cutting an emoji in half, and a short one whole", () => {
    const copy = stayLengthProblemCopy({ field: "bulkName", value: "😀".repeat(50), over: 1 });
    expect(copy).toContain(`“${"😀".repeat(40)}…”`);
    expect(copy).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    expect(stayLengthProblemCopy({ field: "unitName", value: "Room 7", over: 1 })).toContain("“Room 7”");
  });
});

describe("#4718 character counter", () => {
  it("appears from 80% of the limit", () => {
    expect(stayCharCounter("a".repeat(3999), 5000)).toBeNull();
    expect(stayCharCounter("a".repeat(4000), 5000)).toEqual({ label: "4,000 / 5,000", over: false });
    expect(stayCharCounter("a".repeat(95), 120)).toBeNull();
    expect(stayCharCounter("a".repeat(96), 120)).toEqual({ label: "96 / 120", over: false });
    expect(stayCharCounter("a".repeat(63), 80)).toBeNull();
    expect(stayCharCounter("a".repeat(64), 80)).not.toBeNull();
  });

  it("is a warning past the limit, not at it", () => {
    expect(stayCharCounter("a".repeat(5000), 5000)?.over).toBe(false);
    expect(stayCharCounter("a".repeat(5001), 5000)).toEqual({ label: "5,001 / 5,000", over: true });
  });
});

describe("#4718 when the editor writes, clears or waits", () => {
  const decide = (over: Partial<Parameters<typeof stayDraftWriteDecision>[0]>) =>
    stayDraftWriteDecision({ ready: true, committed: false, dirty: true, wroteThisSession: false, ...over });

  it("never writes before the stored draft was read: the empty form would replace it", () => {
    expect(decide({ ready: false, dirty: true })).toBe("none");
    expect(decide({ ready: false, dirty: false, wroteThisSession: true })).toBe("none");
  });

  it("never writes or clears after the save landed", () => {
    expect(decide({ committed: true, dirty: true })).toBe("none");
    expect(decide({ committed: true, dirty: false, wroteThisSession: true })).toBe("none");
  });

  it("writes unsaved changes", () => {
    expect(decide({ dirty: true })).toBe("write");
    expect(decide({ dirty: true, wroteThisSession: true })).toBe("write");
  });

  it("clears only a draft this editor wrote, once the host undid their edits", () => {
    expect(decide({ dirty: false, wroteThisSession: true })).toBe("clear");
    // A clean form that never wrote (including the render between a restore
    // and its state landing) leaves storage alone.
    expect(decide({ dirty: false, wroteThisSession: false })).toBe("none");
  });

  it("restores quietly within seconds (a resize), and says so after longer", () => {
    expect(stayDraftAnnounceRestore(NOW - STAY_DRAFT_QUIET_RESTORE_MS + 1, NOW)).toBe(false);
    expect(stayDraftAnnounceRestore(NOW - STAY_DRAFT_QUIET_RESTORE_MS, NOW)).toBe(true);
  });
});

describe("#4718 half-typed text (not yet added) in the draft", () => {
  const typed: StayPendingText = {
    bulkNames: { prefix: "Suite", from: "1", to: "9", draft: "Garden room" },
    unitNames: { prefix: null, from: "", to: "", draft: "Room 7" },
    amenity: "Sau",
  };

  it("round-trips through storage exactly as typed", () => {
    const parsed = parseStayOfferingDraftFields(
      JSON.parse(JSON.stringify(fields({ pending: typed }))),
    );
    expect(parsed?.pending).toEqual(typed);
  });

  it("restores a draft written before this field existed, with nothing pending", () => {
    const legacy = JSON.parse(JSON.stringify(fields())) as Record<string, unknown>;
    delete legacy.pending;
    const parsed = parseStayOfferingDraftFields(legacy);
    expect(parsed).not.toBeNull();
    expect(parsed?.name).toBe("Ocean-view double");
    expect(parsed?.pending).toEqual(emptyStayPendingText());
  });

  it.each([["a number", 7], ["an array", []], ["text", "garbage"]])(
    "a pending part that is %s restores as nothing pending, never drops the draft",
    (_label, pending) => {
      const raw = { ...JSON.parse(JSON.stringify(fields())), pending };
      const parsed = parseStayOfferingDraftFields(raw);
      expect(parsed).not.toBeNull();
      expect(parsed?.description).toBe("A long description the host typed.");
      expect(parsed?.pending).toEqual(emptyStayPendingText());
    },
  );

  it("each pending part is read on its own: a bad one comes back empty, the rest as typed", () => {
    const read = (pending: unknown) =>
      parseStayOfferingDraftFields({ ...JSON.parse(JSON.stringify(fields())), pending })?.pending;
    // A builder of another shape (an OTA rollback reading a newer draft) never
    // costs the amenity: after Backspace it may be a saved amenity's only copy.
    expect(read({ ...typed, bulkNames: { ...typed.bulkNames, prefix: 3 } })).toEqual({
      ...typed,
      bulkNames: emptyStayPendingText().bulkNames,
    });
    expect(read({ unitNames: typed.unitNames, amenity: "Sau" })).toEqual({
      ...typed,
      bulkNames: emptyStayPendingText().bulkNames,
    });
    expect(read({ ...typed, unitNames: { renamed: "Room 7" } })).toEqual({
      ...typed,
      unitNames: emptyStayPendingText().unitNames,
    });
    expect(read({ ...typed, amenity: ["Sau"] })).toEqual({ ...typed, amenity: "" });
  });

  it("keeps an untouched prefix (null) apart from one the host cleared (empty)", () => {
    const cleared = parseStayPendingText({
      ...typed,
      bulkNames: { ...typed.bulkNames, prefix: "" },
    });
    expect(cleared.bulkNames.prefix).toBe("");
    expect(parseStayPendingText(typed).unitNames.prefix).toBeNull();
  });

  it("cuts over-long text by characters (an emoji is one) and keeps the rest of the draft", () => {
    // A saved amenity longer than the box's own limit can be pulled back into
    // it with Backspace: it must come back, not sink the whole draft.
    const long = "🛁".repeat(STAY_PENDING_LIMITS.amenity + 5);
    const parsed = parseStayOfferingDraftFields({
      ...JSON.parse(JSON.stringify(fields())),
      pending: {
        ...typed,
        amenity: long,
        bulkNames: { ...typed.bulkNames, draft: "x".repeat(500), from: "1".repeat(40) },
      },
    });
    expect(parsed).not.toBeNull();
    expect(Array.from(parsed?.pending.amenity ?? "")).toHaveLength(STAY_PENDING_LIMITS.amenity);
    expect(parsed?.pending.amenity.startsWith("🛁")).toBe(true);
    expect(parsed?.pending.bulkNames.draft).toHaveLength(STAY_PENDING_LIMITS.draft);
    expect(parsed?.pending.bulkNames.from).toHaveLength(STAY_PENDING_LIMITS.number);
    expect(parsed?.name).toBe("Ocean-view double");
    // The restore cap never cuts what the box itself accepts.
    expect(STAY_PENDING_LIMITS.amenity).toBeGreaterThanOrEqual(CHIP_MAX_LENGTH);
    expect(STAY_PENDING_LIMITS.draft).toBeGreaterThanOrEqual(STAY_TEXT_LIMITS.name);
  });

  describe("unsaved-changes signature", () => {
    const both = { bulkNames: true, unitNames: true, defaultPrefix: "Room" };
    const clean = stayPendingSignature(emptyStayPendingText(), both);
    const sig = (pending: Partial<StayPendingText>, visible = both): string =>
      stayPendingSignature({ ...emptyStayPendingText(), ...pending }, visible);
    const names = (over: Partial<StayPendingText["bulkNames"]>) => ({
      ...emptyStayPendingText().bulkNames,
      ...over,
    });

    it("whitespace alone is not a change", () => {
      expect(sig({ amenity: "   " })).toBe(clean);
      expect(sig({ bulkNames: names({ draft: "  ", from: " " }) })).toBe(clean);
    });

    it("typed text is a change, in every box", () => {
      expect(sig({ amenity: "Sau" })).not.toBe(clean);
      expect(sig({ bulkNames: names({ draft: "Room 7" }) })).not.toBe(clean);
      expect(sig({ unitNames: names({ from: "101" }) })).not.toBe(clean);
      expect(sig({ unitNames: names({ to: "120" }) })).not.toBe(clean);
    });

    it("an untouched prefix, or one put back to the default, is not a change; a cleared one is", () => {
      expect(sig({ bulkNames: names({ prefix: null }) })).toBe(clean);
      expect(sig({ bulkNames: names({ prefix: "Room" }) })).toBe(clean);
      expect(sig({ bulkNames: names({ prefix: "" }) })).not.toBe(clean);
      expect(sig({ bulkNames: names({ prefix: "Suite" }) })).not.toBe(clean);
    });

    it("text in a builder the host cannot see is not a change (the draft still keeps it)", () => {
      const hidden = { bulkNames: false, unitNames: false, defaultPrefix: "Room" };
      expect(
        sig({ bulkNames: names({ draft: "Room 7" }), unitNames: names({ from: "101" }) }, hidden),
      ).toBe(stayPendingSignature(emptyStayPendingText(), hidden));
      // The amenity box is always showing.
      expect(sig({ amenity: "Sau" }, hidden)).not.toBe(
        stayPendingSignature(emptyStayPendingText(), hidden),
      );
    });
  });
});

describe("#4718 Save adds a half-typed amenity", () => {
  it("adds it whole, even past what the box lets a host type (a pulled-back saved amenity)", () => {
    const long = "Complimentary airport shuttle service daily";
    expect(long.length).toBeGreaterThan(CHIP_MAX_LENGTH);
    expect(stayCommitPendingAmenity(["Wi-Fi"], `  ${long} `, 30)).toEqual({
      amenities: ["Wi-Fi", long],
      pending: "",
    });
  });

  it("a duplicate (any case) is already there: nothing added, the text goes", () => {
    expect(stayCommitPendingAmenity(["Wi-Fi"], "wi-fi", 30)).toEqual({
      amenities: ["Wi-Fi"],
      pending: "",
    });
  });

  it("with the list full nothing is added and the text stays where the host sees it", () => {
    const full = Array.from({ length: 30 }, (_, i) => `A${i}`);
    expect(stayCommitPendingAmenity(full, "Sauna", 30)).toEqual({ amenities: full, pending: "Sauna" });
  });

  it("whitespace is nothing", () => {
    expect(stayCommitPendingAmenity(["Wi-Fi"], "   ", 30)).toEqual({
      amenities: ["Wi-Fi"],
      pending: "",
    });
  });
});

describe("#4718 a full amenity list refuses Save with the typed text named", () => {
  it("names the text and the limit", () => {
    expect(stayAmenityCapCopy("  Rooftop pool ", 30)).toBe(
      "“Rooftop pool” isn’t in your amenities: 30 is the most you can add. Remove one, then Save again.",
    );
  });
  it("shortens long text by characters, never splitting an emoji", () => {
    const long = "🏊".repeat(45);
    const copy = stayAmenityCapCopy(long, 30);
    expect(copy.startsWith(`“${"🏊".repeat(39)}…”`)).toBe(true);
    expect(stayAmenityCapCopy("a".repeat(40), 30)).toContain(`“${"a".repeat(40)}”`);
  });
});
