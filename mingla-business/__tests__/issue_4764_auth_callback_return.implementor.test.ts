// MINGLA-INVARIANT: I-4764-AUTH-CALLBACK-RETURN | issue #4764 | The web OAuth return page records why sign-in came back (sessionStorage "cancelled" or "failed", never in the URL), returns at once on a cancel and after 2.5 s on a failure, and resumes a stored same-site next through /auth?next=, consuming the stored value.
/**
 * #4764 Phase 1 (F6 / F11) — public/auth/callback.html.
 *
 * The page's REAL inline <script> is run in a node `vm` context against a fake
 * window (location, sessionStorage, localStorage, history, setTimeout, fetch),
 * so this tests what ships, not a description of it.
 *
 * fails-on-revert: wait 2.5 s on a cancel again, call an Apple cancel
 * (user_cancelled_authorize / user_cancelled) a failure, stop recording the reason
 * (or put it in the URL), forget the stored next (or leave it behind for the
 * next sign-in), accept a stored value that is not a path, or stop persisting
 * the session.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { describe, expect, jest, test } from "@jest/globals";

const HTML = fs.readFileSync(path.join(__dirname, "..", "public", "auth", "callback.html"), "utf8");
const STORAGE_KEY = "sb-gqnoajqerqhnvulmnyvv-auth-token";
const NEXT_KEY = "mingla.biz.auth.next";
const RETURN_KEY = "mingla.biz.auth.return";

const inlineScript = (): string => {
  const scripts = [...HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  expect(scripts).toHaveLength(1);
  return scripts[0][1];
};

class FakeStorage {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

type FakeElement = { textContent: string; style: Record<string, string>; attributes: Record<string, string>; setAttribute: (k: string, v: string) => void };
const element = (): FakeElement => {
  const el: FakeElement = {
    textContent: "",
    style: {},
    attributes: {},
    setAttribute: (key, value) => {
      el.attributes[key] = value;
    },
  };
  return el;
};

const base64url = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const runCallback = async (options: {
  search?: string;
  hash?: string;
  storedNext?: string;
  fetchUser?: unknown;
  fetchFails?: boolean;
}) => {
  const replace = jest.fn((_url: string) => undefined);
  const replaceState = jest.fn((..._args: unknown[]) => undefined);
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const sessionStorage = new FakeStorage();
  const localStorage = new FakeStorage();
  if (options.storedNext !== undefined) sessionStorage.setItem(NEXT_KEY, options.storedNext);
  localStorage.setItem(`${STORAGE_KEY}-code-verifier`, "verifier");
  const elements: Record<string, FakeElement> = {
    title: element(),
    message: element(),
    action: element(),
    retry: element(),
  };
  const fetch = jest.fn(async (_url: string, _init: unknown) => {
    if (options.fetchFails) throw new Error("offline");
    return { ok: true, status: 200, json: async () => options.fetchUser ?? { id: "user-1", email: "seth@usemingla.com" } };
  });
  const window = {
    location: { search: options.search ?? "", hash: options.hash ?? "", replace },
    sessionStorage,
    localStorage,
    history: { replaceState },
    setTimeout: (fn: () => void, ms: number) => {
      timers.push({ fn, ms });
      return timers.length;
    },
  };
  const context = vm.createContext({
    window,
    document: { getElementById: (id: string) => elements[id] ?? null },
    fetch,
    atob: (value: string) => Buffer.from(value, "base64").toString("binary"),
    URLSearchParams,
  });
  vm.runInContext(inlineScript(), context);
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
  return { replace, replaceState, timers, sessionStorage, localStorage, elements, fetch };
};

describe("#4764 F6 a cancelled or failed sign-in comes back with a reason", () => {
  test("?error=access_denied -> / immediately, reason cancelled in sessionStorage", async () => {
    const r = await runCallback({ search: "?error=access_denied&error_description=User+cancelled" });
    expect(r.replace).not.toHaveBeenCalled();
    expect(r.timers).toHaveLength(1);
    expect(r.timers[0].ms).toBe(0);
    r.timers[0].fn();
    expect(r.replace).toHaveBeenCalledTimes(1);
    expect(r.replace).toHaveBeenCalledWith("/");
    expect(r.sessionStorage.getItem(RETURN_KEY)).toBe("cancelled");
    expect(r.elements.retry.attributes.href).toBe("/");
    expect(r.elements.action.style.display).toBe("block");
  });

  test("#error=access_denied&error_description=x -> the same", async () => {
    const r = await runCallback({ hash: "#error=access_denied&error_description=x" });
    expect(r.timers).toHaveLength(1);
    expect(r.timers[0].ms).toBe(0);
    r.timers[0].fn();
    expect(r.replace).toHaveBeenCalledWith("/");
    expect(r.sessionStorage.getItem(RETURN_KEY)).toBe("cancelled");
  });

  // Apple's own cancel values (Supabase passes the provider's error on): a
  // person who backed out of Apple is told "cancelled", at once, not "failed".
  test.each([
    ["?error=user_cancelled_authorize&error_description=x"],
    ["#error=user_cancelled_authorize"],
    ["?error=user_cancelled"],
    ["#error=user_cancelled&error_description=The+user+cancelled"],
  ])("Apple cancel %s -> / immediately, reason cancelled", async (part) => {
    const r = await runCallback(part.startsWith("?") ? { search: part } : { hash: part });
    expect(r.timers).toHaveLength(1);
    expect(r.timers[0].ms).toBe(0);
    r.timers[0].fn();
    expect(r.replace).toHaveBeenCalledWith("/");
    expect(r.sessionStorage.getItem(RETURN_KEY)).toBe("cancelled");
  });

  test.each([["?error=User_Cancelled"], ["?error=user_cancelled_authorize_x"], ["?error_code=user_cancelled"], ["?error=cancelled"]])(
    "only the exact cancel values count: %s -> failed after 2500 ms",
    async (search) => {
      const r = await runCallback({ search });
      expect(r.timers).toHaveLength(1);
      expect(r.timers[0].ms).toBe(2500);
      r.timers[0].fn();
      expect(r.sessionStorage.getItem(RETURN_KEY)).toBe("failed");
    },
  );

  test("?error=server_error -> / after 2500 ms, reason failed", async () => {
    const r = await runCallback({ search: "?error=server_error&error_description=boom" });
    expect(r.timers).toHaveLength(1);
    expect(r.timers[0].ms).toBe(2500);
    expect(r.replace).not.toHaveBeenCalled();
    r.timers[0].fn();
    expect(r.replace).toHaveBeenCalledWith("/");
    expect(r.sessionStorage.getItem(RETURN_KEY)).toBe("failed");
  });

  test("no session returned -> / after 2500 ms, reason failed", async () => {
    const r = await runCallback({ hash: "#access_token=only" });
    expect(r.timers[0].ms).toBe(2500);
    r.timers[0].fn();
    expect(r.replace).toHaveBeenCalledWith("/");
    expect(r.sessionStorage.getItem(RETURN_KEY)).toBe("failed");
  });

  test("the reason is only ever from the fixed list", async () => {
    const r = await runCallback({ search: "?error=%3Cscript%3E&error_code=x" });
    r.timers[0].fn();
    expect(r.sessionStorage.getItem(RETURN_KEY)).toBe("failed");
  });

  test("the reason never travels in the URL", async () => {
    for (const search of ["?error=access_denied", "?error=server_error"]) {
      const r = await runCallback({ search, storedNext: "/brand/1" });
      r.timers[0].fn();
      const destination = r.replace.mock.calls[0][0];
      expect(destination).not.toContain("auth_error");
      expect(destination).not.toContain("cancelled");
      expect(destination).not.toContain("failed");
      expect(r.elements.retry.attributes.href).toBe(destination);
    }
  });

  test("a sign-in that worked leaves no reason behind", async () => {
    const r = await runCallback({ hash: "#access_token=a.b.c&refresh_token=r" });
    expect(r.sessionStorage.getItem(RETURN_KEY)).toBeNull();
  });
});

describe("#4764 F11 a stored next resumes through /auth", () => {
  test("cancel with stored /brand/1 -> /auth?next=%2Fbrand%2F1 at once, key removed", async () => {
    const r = await runCallback({ search: "?error=access_denied", storedNext: "/brand/1" });
    expect(r.timers[0].ms).toBe(0);
    r.timers[0].fn();
    expect(r.replace).toHaveBeenCalledWith("/auth?next=%2Fbrand%2F1");
    expect(r.sessionStorage.getItem(NEXT_KEY)).toBeNull();
    expect(r.sessionStorage.getItem(RETURN_KEY)).toBe("cancelled");
  });

  test("failure with stored /brand/1 -> /auth?next=%2Fbrand%2F1 after 2500 ms", async () => {
    const r = await runCallback({ search: "?error=server_error", storedNext: "/brand/1" });
    expect(r.timers[0].ms).toBe(2500);
    r.timers[0].fn();
    expect(r.replace).toHaveBeenCalledWith("/auth?next=%2Fbrand%2F1");
    expect(r.sessionStorage.getItem(NEXT_KEY)).toBeNull();
    expect(r.sessionStorage.getItem(RETURN_KEY)).toBe("failed");
  });

  test.each([["https://evil.example/phish"], ["brand/1"], ["javascript:alert(1)"], [""]])(
    "a stored value that is not a path (%p) is dropped and removed",
    async (stored) => {
      const r = await runCallback({ search: "?error=access_denied", storedNext: stored });
      r.timers[0].fn();
      expect(r.replace).toHaveBeenCalledWith("/");
      expect(r.sessionStorage.getItem(NEXT_KEY)).toBeNull();
    },
  );
});

describe("#4764 success path", () => {
  const SUCCESS = "#access_token=header.payload.sig&refresh_token=refresh-1&expires_in=3600&token_type=bearer";

  test("no stored next -> / and the session is persisted", async () => {
    const r = await runCallback({ hash: SUCCESS });
    expect(r.timers).toHaveLength(0);
    expect(r.replace).toHaveBeenCalledTimes(1);
    expect(r.replace).toHaveBeenCalledWith("/");
    const saved = JSON.parse(r.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.access_token).toBe("header.payload.sig");
    expect(saved.refresh_token).toBe("refresh-1");
    expect(saved.user).toEqual({ id: "user-1", email: "seth@usemingla.com" });
    expect(r.localStorage.getItem(`${STORAGE_KEY}-code-verifier`)).toBeNull();
    expect(r.replaceState).toHaveBeenCalledWith(null, "", "/auth/callback");
  });

  test("stored /brand/1 -> /auth?next=%2Fbrand%2F1, key removed", async () => {
    const r = await runCallback({ hash: SUCCESS, storedNext: "/brand/1" });
    expect(r.replace).toHaveBeenCalledTimes(1);
    expect(r.replace).toHaveBeenCalledWith("/auth?next=%2Fbrand%2F1");
    expect(r.sessionStorage.getItem(NEXT_KEY)).toBeNull();
    expect(r.localStorage.getItem(STORAGE_KEY)).not.toBeNull();
  });

  test("a stored value that is not a path is ignored on success", async () => {
    const r = await runCallback({ hash: SUCCESS, storedNext: "https://evil.example" });
    expect(r.replace).toHaveBeenCalledWith("/");
    expect(r.sessionStorage.getItem(NEXT_KEY)).toBeNull();
  });

  test("user lookup failing falls back to the token's own claims", async () => {
    const token = `${base64url({ alg: "HS256" })}.${base64url({ sub: "user-9", email: "a@b.co", aud: "authenticated", role: "authenticated" })}.sig`;
    const r = await runCallback({ hash: `#access_token=${token}&refresh_token=r`, fetchFails: true });
    expect(r.replace).toHaveBeenCalledWith("/");
    const saved = JSON.parse(r.localStorage.getItem(STORAGE_KEY)!);
    expect(saved.user.id).toBe("user-9");
  });
});
