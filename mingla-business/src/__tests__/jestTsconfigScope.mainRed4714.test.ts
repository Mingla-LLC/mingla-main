/**
 * Main red, 2 Dec 2026 (toward #4691, PR #4714) — the business CI batch lane
 * crashed with "JavaScript heap out of memory" because ts-jest type-checked
 * each test against the WHOLE app program (tsconfig.json includes every
 * .ts/.tsx), ~3.9 GB per worker. The default jest config must point ts-jest at
 * tsconfig.jest.json, which keeps tsconfig.json's compiler options but
 * pre-loads no files.
 */
import { readFileSync } from "fs";
import path from "path";

import * as ts from "typescript";

const root = path.resolve(__dirname, "../..");

// eslint-disable-next-line @typescript-eslint/no-require-imports
const jestConfig = require(path.join(root, "jest.config.cjs")) as {
  transform: Record<string, unknown>;
};

describe("ts-jest program scope (main red, toward #4691)", () => {
  it("the default ts/tsx transform uses tsconfig.jest.json", () => {
    const entry = jestConfig.transform["^.+\\.(ts|tsx)$"] as [string, { tsconfig?: unknown }];
    expect(entry[0]).toBe("ts-jest");
    expect(entry[1].tsconfig).toBe("<rootDir>/tsconfig.jest.json");
  });

  it("tsconfig.jest.json extends tsconfig.json and pre-loads no files", () => {
    const text = readFileSync(path.join(root, "tsconfig.jest.json"), "utf8");
    const parsed = ts.parseConfigFileTextToJson("tsconfig.jest.json", text);
    expect(parsed.error).toBeUndefined();
    const config = parsed.config as {
      extends?: string;
      include?: unknown[];
      files?: unknown[];
      compilerOptions?: { jsx?: string };
    };
    expect(config.extends).toBe("./tsconfig.json");
    expect(config.include).toEqual([]);
    expect(config.files).toEqual([]);
    expect(config.compilerOptions?.jsx).toBe("react-jsx");
  });

  it("resolves to tsconfig.json's compiler options with zero root files", () => {
    const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined };
    const jest = ts.getParsedCommandLineOfConfigFile(path.join(root, "tsconfig.jest.json"), {}, host);
    const app = ts.getParsedCommandLineOfConfigFile(path.join(root, "tsconfig.json"), {}, host);
    expect(jest?.fileNames).toEqual([]);
    expect(jest?.options.strict).toBe(app?.options.strict);
    expect(jest?.options.paths).toEqual(app?.options.paths);
    // The whole-app program this replaced is large; keep the contrast visible.
    expect((app?.fileNames.length ?? 0) > 1000).toBe(true);
  });
});
