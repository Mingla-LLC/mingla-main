// MINGLA-INVARIANT: I-4764-TAB-HAD-USER | issue #4764 | useSignedOutRedirect resumes an allowlisted page only while this tab has never had a user; after a sign-out it always sends to "/".
/**
 * #4764 Phase 1 (F11) — useSignedOutRedirect, the function app/_layout.tsx's
 * `redirectToSignIn` branch calls. Rendered for real with react-test-renderer.
 *
 * fails-on-revert: remember a user that was never seen, forget one on
 * sign-out, never remember one, or ignore the memory.
 */
import React from "react";
import { afterEach, describe, expect, test } from "@jest/globals";

import { TAB_HAD_USER_KEY, resumablePage, useSignedOutRedirect } from "../useSignedOutRedirect";

type RenderTree = { update: (element: React.ReactElement) => void; unmount: () => void };
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => RenderTree;
  act: (callback: () => void) => void;
};

const PAGE = "/brand/123";
const RESUME = "/auth?next=%2Fbrand%2F123";

/** Renders the hook as the layout does and records, after each commit, where PAGE would go. */
function mount() {
  const seen: string[] = [];
  function Probe({ user }: { user: unknown }) {
    const target = useSignedOutRedirect(user);
    React.useEffect(() => {
      seen.push(target(PAGE));
    });
    return null;
  }
  let tree: RenderTree | null = null;
  const render = (user: unknown) =>
    TestRenderer.act(() => {
      if (tree === null) tree = TestRenderer.create(<Probe user={user} />);
      else tree.update(<Probe user={user} />);
    });
  return { seen, render, unmount: () => TestRenderer.act(() => tree?.unmount()) };
}

describe("#4764 F11 useSignedOutRedirect", () => {
  test("a tab that never had a user resumes the page", () => {
    const probe = mount();
    probe.render(null);
    probe.render(undefined);
    expect(probe.seen).toEqual([RESUME, RESUME]);
    probe.unmount();
  });

  test("once a user is seen, every later sign-out goes to /", () => {
    const probe = mount();
    probe.render(null);
    probe.render({ id: "u1" });
    probe.render(null);
    probe.render(null);
    expect(probe.seen).toEqual([RESUME, "/", "/", "/"]);
    probe.unmount();
  });

  test("a page off the allowlist goes to / even in a fresh tab", () => {
    let target: ((p: string) => string) | null = null;
    function Grab() {
      target = useSignedOutRedirect(null);
      return null;
    }
    let tree: RenderTree | null = null;
    TestRenderer.act(() => {
      tree = TestRenderer.create(<Grab />);
    });
    expect(target!("/settings")).toBe("/");
    TestRenderer.act(() => tree?.unmount());
  });

  test("a fresh tab (a new mount) starts without a user again", () => {
    const first = mount();
    first.render({ id: "u1" });
    first.unmount();
    const second = mount();
    second.render(null);
    expect(second.seen).toEqual([RESUME]);
    second.unmount();
  });
});

describe("#4764 PR review: the resumed page keeps its query and fragment", () => {
  const g = globalThis as { window?: unknown };
  const original = g.window;
  afterEach(() => {
    if (original === undefined) delete g.window;
    else g.window = original;
  });

  /** Where a fresh tab's signed-out visit goes, with the browser at `href`. */
  const redirectFor = (pathname: string, location: { pathname: string; search: string; hash: string } | null) => {
    if (location === null) delete g.window;
    else g.window = { location };
    let target: ((p: string) => string) | null = null;
    function Grab() {
      target = useSignedOutRedirect(null);
      return null;
    }
    let tree: RenderTree | null = null;
    TestRenderer.act(() => {
      tree = TestRenderer.create(<Grab />);
    });
    const out = target!(pathname);
    TestRenderer.act(() => tree?.unmount());
    return out;
  };

  test("the bank-setup return keeps resume_brand", () => {
    expect(redirectFor("/brand/new", { pathname: "/brand/new", search: "?resume_brand=b1", hash: "" })).toBe(
      "/auth?next=%2Fbrand%2Fnew%3Fresume_brand%3Db1",
    );
  });

  test("the Ari draft keeps its id, and a fragment survives", () => {
    expect(redirectFor("/ari", { pathname: "/ari", search: "?draft=d1", hash: "" })).toBe("/auth?next=%2Fari%3Fdraft%3Dd1");
    expect(redirectFor("/stay/abc", { pathname: "/stay/abc", search: "?x=1", hash: "#rooms" })).toBe(
      "/auth?next=%2Fstay%2Fabc%3Fx%3D1%23rooms",
    );
  });

  test("a browser on another path never lends its query", () => {
    expect(redirectFor("/brand/123", { pathname: "/brand/new", search: "?resume_brand=b1", hash: "" })).toBe(
      "/auth?next=%2Fbrand%2F123",
    );
  });

  test("no browser (native): the pathname alone", () => {
    expect(redirectFor("/brand/123", null)).toBe("/auth?next=%2Fbrand%2F123");
  });

  test("a query never turns a page off the allowlist into a resume", () => {
    expect(redirectFor("/settings", { pathname: "/settings", search: "?next=/brand/1", hash: "" })).toBe("/");
  });

  test("resumablePage", () => {
    expect(resumablePage("/a", { pathname: "/a", search: "?q=1", hash: "#h" })).toBe("/a?q=1#h");
    expect(resumablePage("/a", { pathname: "/b", search: "?q=1", hash: "" })).toBe("/a");
    expect(resumablePage(null, { pathname: "/a", search: "?q=1", hash: "" })).toBeNull();
    expect(resumablePage("/a", null)).toBe("/a");
  });
});

describe("#4764 PR review: a signed-in tab is remembered across reloads", () => {
  const g = globalThis as { window?: unknown };
  const original = g.window;
  afterEach(() => {
    if (original === undefined) delete g.window;
    else g.window = original;
  });

  /** A tab's sessionStorage; `blocked` makes every read and write throw. */
  const tab = (blocked: "none" | "read" | "write" = "none") => {
    const items = new Map<string, string>();
    const storage = {
      getItem: (key: string) => {
        if (blocked === "read") throw new Error("SecurityError");
        return items.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        if (blocked === "write" || blocked === "read") throw new Error("SecurityError");
        items.set(key, value);
      },
    };
    g.window = { location: { pathname: PAGE, search: "", hash: "" }, sessionStorage: storage };
    return items;
  };

  test("seeing a user stores a plain flag, nothing about who", () => {
    const items = tab();
    const probe = mount();
    probe.render({ id: "user-a", email: "a@example.com" });
    probe.unmount();
    expect([...items.entries()]).toEqual([[TAB_HAD_USER_KEY, "1"]]);
  });

  test("a reload after sign-out (a fresh mount, same tab) never resumes the old page", () => {
    tab();
    const before = mount();
    before.render({ id: "user-a" });
    before.render(null);
    before.unmount();
    const afterReload = mount();
    afterReload.render(null);
    expect(afterReload.seen).toEqual(["/"]);
    afterReload.unmount();
  });

  test("a new tab (empty storage) that never had a user still resumes", () => {
    tab();
    const probe = mount();
    probe.render(null);
    expect(probe.seen).toEqual([RESUME]);
    probe.unmount();
  });

  test("storage that cannot be read means no resume", () => {
    tab("read");
    const probe = mount();
    probe.render(null);
    expect(probe.seen).toEqual(["/"]);
    probe.unmount();
  });

  test("storage that cannot be written still remembers the user in this page", () => {
    tab("write");
    const probe = mount();
    probe.render({ id: "user-a" });
    probe.render(null);
    expect(probe.seen).toEqual(["/", "/"]);
    probe.unmount();
  });
});
