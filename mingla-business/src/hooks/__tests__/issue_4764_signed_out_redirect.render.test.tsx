// MINGLA-INVARIANT: I-4764-TAB-HAD-USER | issue #4764 | useSignedOutRedirect resumes an allowlisted page only while this tab has never had a user; after a sign-out it always sends to "/".
/**
 * #4764 Phase 1 (F11) — useSignedOutRedirect, the function app/_layout.tsx's
 * `redirectToSignIn` branch calls. Rendered for real with react-test-renderer.
 *
 * fails-on-revert: remember a user that was never seen, forget one on
 * sign-out, never remember one, or ignore the memory.
 */
import React from "react";
import { describe, expect, test } from "@jest/globals";

import { useSignedOutRedirect } from "../useSignedOutRedirect";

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
