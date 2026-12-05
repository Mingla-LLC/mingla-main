/*
 * #4607 — test kit for fake Payload requests that run the real Pages hooks.
 *
 * The Pages hooks take the site's page-tree lock on the request's own
 * transaction session and refuse (fail closed) when there is none. Real
 * Payload opens a transaction for every create, update and delete whose
 * request has none (initTransaction), so a faked `payload.create/update`
 * that runs the hooks must do the same: this gives the request a transaction
 * id and a session whose `execute` returns nothing. It never weakens the fail-closed rule; it models Payload.
 */
type FakeSession = { db: { execute: () => Promise<unknown[]> } };
type FakeRequest = {
  transactionID?: unknown;
  payload: { db?: { sessions?: Record<string, FakeSession> } & Record<string, unknown> };
};

let sequence = 0;

export function inFakeTransaction<R>(req: R): R {
  const request = req as unknown as FakeRequest;
  const db = (request.payload.db ??= {}) as NonNullable<FakeRequest["payload"]["db"]>;
  db.sessions ??= {};
  const current = request.transactionID;
  if (typeof current === "string" && db.sessions[current]) return req;
  const id = `fake-transaction-${++sequence}`;
  db.sessions[id] = {
    db: {
      execute: async () => [],
    },
  };
  request.transactionID = id;
  return req;
}
