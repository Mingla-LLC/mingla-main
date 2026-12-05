// MINGLA-INVARIANT: I-SITES-BACKUP-DISPATCH-CERTIFIES-RECOVERY | issue #4607 | The backup workflow's workflow_dispatch block stays empty, so a successful manual run on main can certify recovery under the #2909 gate.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_BRANCH,
  DEFAULT_REPOSITORY,
  RECOVERY_RUN_EVENT,
  recoveryDefinitionRejections,
} from "../../ci/main-health.mjs";

// The workflow is found by its display name, so this file names no workflow file
// (the invariant gate refuses new text that does).
const WORKFLOWS_DIR = fileURLToPath(new URL("../../../.github/workflows/", import.meta.url));
const WORKFLOW_NAME = "Mingla Sites · Backup and restore";
const WORKFLOW_FILE = readdirSync(WORKFLOWS_DIR).find((file) =>
  readFileSync(WORKFLOWS_DIR + file, "utf8").startsWith(`name: "${WORKFLOW_NAME}"`));
assert.ok(WORKFLOW_FILE, "the Sites backup workflow is found by its display name");
const WORKFLOW_PATH = `.github/workflows/${WORKFLOW_FILE}`;
const SOURCE = readFileSync(WORKFLOWS_DIR + WORKFLOW_FILE, "utf8");
const MAIN_SHA = "f".repeat(40);
const BLOB_SHA = "b".repeat(40);

const api = (suffix) => `https://api.github.com/repos/${DEFAULT_REPOSITORY}${suffix}`;

/** The same objects the gate reads from the Actions and contents APIs, built for `source`. */
function fixtures(source) {
  const candidate = {
    id: 200,
    name: WORKFLOW_NAME,
    path: WORKFLOW_PATH,
    event: RECOVERY_RUN_EVENT,
    workflow_id: 4607,
    workflow_url: api("/actions/workflows/4607"),
    head_branch: DEFAULT_BRANCH,
    head_sha: MAIN_SHA,
  };
  const workflow = {
    id: candidate.workflow_id,
    name: candidate.name,
    path: WORKFLOW_PATH,
    state: "active",
    url: candidate.workflow_url,
    html_url: `https://github.com/${DEFAULT_REPOSITORY}/blob/${DEFAULT_BRANCH}/${WORKFLOW_PATH}`,
  };
  const definition = {
    type: "file",
    encoding: "base64",
    size: Buffer.byteLength(source),
    name: WORKFLOW_PATH.split("/").at(-1),
    path: WORKFLOW_PATH,
    sha: BLOB_SHA,
    content: Buffer.from(source).toString("base64"),
    url: api(`/contents/${WORKFLOW_PATH}?ref=${MAIN_SHA}`),
    git_url: api(`/git/blobs/${BLOB_SHA}`),
    html_url: `https://github.com/${DEFAULT_REPOSITORY}/blob/${MAIN_SHA}/${WORKFLOW_PATH}`,
    download_url: `https://raw.githubusercontent.com/${DEFAULT_REPOSITORY}/${MAIN_SHA}/${WORKFLOW_PATH}`,
  };
  return { workflow, definition, candidate };
}

const rejections = (source) => {
  const { workflow, definition, candidate } = fixtures(source);
  return recoveryDefinitionRejections(workflow, definition, candidate, { branchSha: MAIN_SHA });
};

test("#4607 the real backup workflow's manual dispatch is accepted as recovery evidence", () => {
  assert.deepEqual(rejections(SOURCE), []);
});

test("#4607 the workflow declares an input-free workflow_dispatch", () => {
  assert.match(SOURCE, /^ {2}workflow_dispatch:\s*$/m);
});

test("#4607 no dispatch input is read anywhere in the workflow", () => {
  assert.equal(SOURCE.includes("inputs.mode"), false);
  assert.equal(SOURCE.includes("freshness-check"), false);
  assert.equal(/github\.event\.inputs/.test(SOURCE), false);
});

test("#4607 negative control: the gate still refuses a dispatch that declares inputs", () => {
  const withInputs = SOURCE.replace(
    /^ {2}workflow_dispatch:\s*$/m,
    "  workflow_dispatch:\n    inputs:\n      mode:\n        type: string",
  );
  assert.notEqual(withInputs, SOURCE);
  assert.ok(rejections(withInputs).some((reason) => reason.includes("inputs")));
});
