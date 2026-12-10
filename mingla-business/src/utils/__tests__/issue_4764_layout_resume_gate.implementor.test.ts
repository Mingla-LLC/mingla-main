// MINGLA-INVARIANT: I-4764-LAYOUT-RESUME-GATE | issue #4764 | The web sign-in gate sends a cold signed-out visitor to /auth?next=<page> only while this tab has never had a user; after a sign-out, and on the native and ceiling branches, it sends to "/".
/**
 * #4764 Phase 1 (F11) — app/_layout.tsx's `redirectToSignIn` branch.
 *
 * Same method as orch_1373_auth_route_gate.test.ts: the REAL branch text is
 * sliced out of the shipped layout and EXECUTED (the TypeScript compiler turns
 * its JSX into `React.createElement` calls against a recording stand-in) with
 * the REAL `signInResumeTarget` injected. Nothing is reimplemented here, so a
 * rewired layout is what runs.
 *
 * fails-on-revert: resume after a sign-out (the next person lands on the
 * previous person's brand), never resume, set `tabHadUserRef` on the wrong
 * condition, or move the native / ceiling branches off "/".
 */
import fs from "node:fs";
import path from "node:path";

import { describe, expect, test } from "@jest/globals";
import ts from "typescript";

import { signInResumeTarget } from "../nextRoute";

const LAYOUT_SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "..", "..", "app", "_layout.tsx"),
  "utf8",
);

type Element = { type: unknown; props: Record<string, unknown> | null };
const React = {
  createElement: (type: unknown, props: Record<string, unknown> | null): Element => ({ type, props }),
};
const Redirect = "Redirect";

/** The body of `if (<condition>) { … }` at the layout's render level. */
const branchBody = (condition: string): string => {
  const escaped = condition.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = [...LAYOUT_SOURCE.matchAll(new RegExp(`\\n  if \\(${escaped}\\) \\{\\n([\\s\\S]*?)\\n  \\}\\n`, "g"))];
  expect(matches).toHaveLength(1);
  return matches[0][1];
};

const run = (body: string, scope: Record<string, unknown>): Element | undefined => {
  const js = ts.transpileModule(`function __branch() {\n${body}\n}`, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
    },
    fileName: "branch.tsx",
  }).outputText;
  const deps = { React, Redirect, signInResumeTarget, ...scope };
  const names = Object.keys(deps);
  const factory = new Function(...names, `${js}\nreturn __branch();`) as (...args: unknown[]) => Element | undefined;
  return factory(...names.map((name) => (deps as Record<string, unknown>)[name]));
};

const hrefOf = (element: Element | undefined): unknown => {
  expect(element).toBeDefined();
  expect(element!.type).toBe("Redirect");
  return element!.props?.href;
};

describe("#4764 F11 (a) the web redirectToSignIn branch", () => {
  const gate = (pathname: string | null, tabHadUser: boolean) =>
    hrefOf(run(branchBody("redirectToSignIn"), { pathname, tabHadUserRef: { current: tabHadUser } }));

  test.each([
    ["/brand/123", "/auth?next=%2Fbrand%2F123"],
    ["/stay/abc", "/auth?next=%2Fstay%2Fabc"],
    ["/join/referral/tok123", "/auth?next=%2Fjoin%2Freferral%2Ftok123"],
  ])("cold visit to %s -> %s", (pathname, href) => {
    expect(gate(pathname, false)).toBe(href);
  });

  test.each([["/settings"], ["/stay/pay/x"], [null]])("cold visit to a page off the allowlist (%p) -> /", (pathname) => {
    expect(gate(pathname, false)).toBe("/");
  });

  test.each([["/brand/123"], ["/stay/abc"], ["/settings"]])(
    "after this tab had a user, %s -> / (never the previous person's page)",
    (pathname) => {
      expect(gate(pathname, true)).toBe("/");
    },
  );
});

describe("#4764 F11 (b) tabHadUserRef is set once a user exists", () => {
  const sliceEffect = (): string => {
    const match = LAYOUT_SOURCE.match(
      /\n {2}(const tabHadUserRef = useRef\(false\);\n {2}useEffect\(\(\) => \{\n[\s\S]*?\n {2}\}, \[user\]\);)/,
    );
    expect(match).not.toBeNull();
    return match![1];
  };

  /** Render the sliced hook code repeatedly with one persistent ref, like React. */
  const makeComponent = () => {
    const ref = { current: undefined as unknown };
    let created = false;
    const effects: Array<{ deps: unknown[] | undefined }> = [];
    const useRef = (initial: unknown) => {
      if (!created) {
        ref.current = initial;
        created = true;
      }
      return ref;
    };
    const useEffect = (effect: () => void, deps?: unknown[]) => {
      effects.push({ deps });
      effect();
    };
    const js = ts.transpileModule(`function __render(user) {\n${sliceEffect()}\nreturn tabHadUserRef;\n}`, {
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const render = new Function("useRef", "useEffect", `${js}\nreturn __render;`)(useRef, useEffect) as (
      user: unknown,
    ) => { current: boolean };
    return { render, effects };
  };

  test("false while no user has been seen", () => {
    const { render } = makeComponent();
    expect(render(null).current).toBe(false);
    expect(render(undefined).current).toBe(false);
  });

  test("true once a user is seen, and stays true after sign-out", () => {
    const { render } = makeComponent();
    expect(render(null).current).toBe(false);
    expect(render({ id: "u1" }).current).toBe(true);
    expect(render(null).current).toBe(true);
  });

  test("the effect depends on user", () => {
    const { render, effects } = makeComponent();
    const user = { id: "u1" };
    render(user);
    expect(effects[0].deps).toEqual([user]);
  });

  test("the gate reads the same ref the effect writes", () => {
    expect(branchBody("redirectToSignIn")).toMatch(/tabHadUserRef\.current \? null : signInResumeTarget\(pathname\)/);
  });
});

describe("#4764 F11 (c) the other sign-in redirects still go to /", () => {
  test("native redirect -> /", () => {
    expect(
      hrefOf(run(branchBody("nativeRedirectToSignIn"), { pathname: "/brand/123", tabHadUserRef: { current: false } })),
    ).toBe("/");
  });

  test("resolution ceiling redirect -> /", () => {
    expect(
      hrefOf(
        run(branchBody("authResolutionExpired && !atSignInRoute && !atSelfAuthRoute"), {
          pathname: "/brand/123",
          tabHadUserRef: { current: false },
        }),
      ),
    ).toBe("/");
  });

  test("signInResumeTarget is used once, only in the web branch", () => {
    const calls = LAYOUT_SOURCE.match(/signInResumeTarget\(/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(branchBody("redirectToSignIn")).toContain("signInResumeTarget(");
  });
});
