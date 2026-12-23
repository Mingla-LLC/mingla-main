// #4847: which of a batch of Gmail messages need a full read. Only the headers (From, To, Cc) and the thread are
// known here; reading and cleaning every message in full used up the function's CPU time on mail that matches no card.
//
// The answer may name a message gmail_ingest_message then ignores (a deleted card, an internal address), and never
// leaves out one it would log: gmail_ingest_message stays the only owner of what is logged. A message is wanted when
//   - an address on it is on a card, and that card does not have the message yet (a card that gets its address after
//     the email arrived is picked up by the next recent pass, as before);
//   - its thread, or a card it matches, has an open setup request (its attachments are kept, #4847 B2);
//   - an address holds characters outside plain ASCII, which only the database's crm_ident_key normalises.
//
// Invariant I-GMAIL-FULL-READ-ONLY-WHEN-WANTED (#4847): a message is read with format=full only when this says so.
//   Test: __tests__/issue_4847_gmail_cpu_budget.implementor.test.ts.

export type MessageHead = { id: string; thread: string | null; addresses: string[] };
export type WantedLookups = {
  /** Cards holding any of these email addresses (lower case). */
  cards: (addresses: string[]) => Promise<{ address: string; record: string }[]>;
  /** The cards that already have these messages from this mailbox. */
  logged: (mailbox: string, ids: string[]) => Promise<{ id: string; record: string }[]>;
  /** Setup requests still open, on any of these threads or cards. */
  openSetups: (threads: string[], records: string[]) => Promise<{ thread: string | null; record: string }[]>;
};

/** Values per lookup, so the request's address stays short. */
export const LOOKUP_CHUNK = 100;

async function chunked<T, R>(values: T[], read: (part: T[]) => Promise<R[]>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < values.length; i += LOOKUP_CHUNK) out.push(...await read(values.slice(i, i + LOOKUP_CHUNK)));
  return out;
}

const PLAIN = /^[\x21-\x7e]+$/;

/** The ids to read in full. A lookup that fails throws: the pass fails and is retried, nothing is skipped. */
export async function wantedMessages(
  look: WantedLookups,
  mailbox: string,
  heads: MessageHead[],
): Promise<Set<string>> {
  const wanted = new Set<string>();
  if (!heads.length) return wanted;
  const plain = new Set<string>();
  for (const h of heads) {
    for (const a of h.addresses) PLAIN.test(a) ? plain.add(a) : wanted.add(h.id);
  }
  const byAddress = new Map<string, string[]>();
  for (const c of await chunked([...plain], look.cards)) {
    byAddress.set(c.address, [...(byAddress.get(c.address) ?? []), c.record]);
  }
  const records = new Map(heads.map((h) => [h.id, new Set(h.addresses.flatMap((a) => byAddress.get(a) ?? []))]));
  const matched = heads.filter((h) => records.get(h.id)!.size > 0).map((h) => h.id);
  const has = new Set((await chunked(matched, (ids) => look.logged(mailbox, ids))).map((l) => `${l.id} ${l.record}`));
  const threads = [...new Set(heads.flatMap((h) => h.thread ? [h.thread] : []))];
  const setups = [
    ...await chunked(threads, (part) => look.openSetups(part, [])),
    ...await chunked([...new Set([...records.values()].flatMap((r) => [...r]))], (part) => look.openSetups([], part)),
  ];
  const openThreads = new Set(setups.map((s) => s.thread));
  const openRecords = new Set(setups.map((s) => s.record));
  for (const h of heads) {
    const mine = [...records.get(h.id)!];
    if (
      mine.some((r) => !has.has(`${h.id} ${r}`) || openRecords.has(r)) ||
      (h.thread !== null && openThreads.has(h.thread))
    ) wanted.add(h.id);
  }
  return wanted;
}
