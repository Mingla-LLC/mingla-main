#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
// #4691: the Stay workspace is retired. Its lifecycle lives in the hotel
// Overview's readiness card and its settings form in Settings › Stay rules,
// which renders inside the venue Settings scroll.
const cardPath = "mingla-business/src/components/stay/StayReadinessCard.tsx";
const rulesPath = "mingla-business/src/components/stay/StayRulesSettings.tsx";
const actionBarPath = "mingla-business/src/components/stay/StayActionBar.tsx";

function requireToken(source, token, label, failures) {
  if (!source.includes(token)) failures.push(`${label}: missing ${token}`);
}

function requireOrder(source, first, second, label, failures) {
  const firstAt = source.indexOf(first);
  const secondAt = source.indexOf(second);
  if (firstAt < 0 || secondAt < 0 || firstAt >= secondAt) {
    failures.push(`${label}: expected ${first} before ${second}`);
  }
}

export function check(files) {
  const failures = [];
  const card = files.card ?? "";
  const rules = files.rules ?? "";
  const actionBar = files.actionBar ?? "";

  // Authoritative lifecycle: neither booking state nor supply alone can claim Live.
  requireToken(
    card,
    'settings?.booking_state === "active" && liveSupply',
    "authoritative active-state conjunction",
    failures,
  );
  // Live: the readiness card (and its Publish) hides; only a not-live Stay
  // shows the checklist.
  requireOrder(
    card,
    "} else if (!isActive) {",
    '<Text style={styles.cardTitle}>Ready to take room bookings</Text>',
    "the readiness checklist renders only while the Stay is not live",
    failures,
  );
  requireToken(
    rules,
    "seededVersionRef.current === settings.version",
    "same-version refetch must not overwrite an in-progress form",
    failures,
  );

  // Reachability: the terminal field sits before the in-flow save, and the
  // form (inside the venue Settings scroll) pins nothing over its fields.
  requireOrder(
    rules,
    'testID="stay-settings-rules"',
    'testID="stay-settings-save"',
    "terminal field must remain reachable before the save",
    failures,
  );
  for (const forbidden of ['position: "absolute"', 'position: "fixed"', 'position: "sticky"', "<StayActionBar"]) {
    if (rules.includes(forbidden)) failures.push(`Stay rules overlay forbidden: ${forbidden}`);
  }

  // Native/narrow parity: safe area plus keyboard suppression remain owned by
  // the pinned component rather than being approximated at a call site.
  for (const token of [
    "if (keyboardVisible) return null",
    "paddingBottom: insets.bottom + space[4]",
    'position: "absolute"',
    "bottom: 0",
  ]) {
    requireToken(actionBar, token, "native keyboard/safe-area action", failures);
  }
  requireToken(card, 'testID="stay-overview-action-bar"', "native keyboard/safe-area action", failures);

  // Invalid/pending/error/retry semantics: validity owns disabled state,
  // pending owns loading, errors stay visible, and the same enabled button
  // keeps submit wired so a failed save can be retried.
  for (const token of [
    "if (!valid || !canEdit) return",
    "disabled={!valid}",
    "loading={save.isPending}",
    "{save.isError ? (",
    "onPress={submit}",
  ]) {
    requireToken(rules, token, "save-state contract", failures);
  }

  // Accessibility remains semantic at 200% zoom / Dynamic Type: readiness
  // rows are buttons and the editable terminal field has a label.
  requireToken(card, 'accessibilityRole="button"', "management keyboard navigation", failures);
  requireToken(rules, "accessibilityLabel={label}", "form-field accessible name", failures);

  return failures;
}

function readFiles() {
  return {
    card: fs.readFileSync(path.join(root, cardPath), "utf8"),
    rules: fs.readFileSync(path.join(root, rulesPath), "utf8"),
    actionBar: fs.readFileSync(path.join(root, actionBarPath), "utf8"),
  };
}

function selfTest() {
  const valid = readFiles();
  const baseline = check(valid);
  if (baseline.length > 0) throw new Error(`baseline invalid:\n${baseline.join("\n")}`);
  const reversions = [
    ["card", 'settings?.booking_state === "active" && liveSupply', 'settings?.booking_state === "active"', "authoritative active-state conjunction"],
    ["card", "} else if (!isActive) {", "} else {", "only while the Stay is not live"],
    ["rules", "seededVersionRef.current === settings.version", "seededVersionRef.current === null", "same-version refetch"],
    ["rules", 'testID="stay-settings-rules"', 'testID="stay-settings-rules-moved"', "terminal field"],
    ["rules", "  saveRow: {", '  saveRow: { position: "absolute",', "Stay rules overlay forbidden"],
    ["actionBar", "if (keyboardVisible) return null", "", "native keyboard/safe-area action"],
    ["rules", "disabled={!valid}", "disabled={false}", "save-state contract"],
  ];
  for (const [key, from, to, expected] of reversions) {
    const broken = {
      ...valid,
      [key]: expected === "save-state contract"
        ? valid[key].split(from).join(to)
        : valid[key].replace(from, to),
    };
    if (!check(broken).some((failure) => failure.includes(expected))) {
      throw new Error(`true-source reversion escaped: ${expected}`);
    }
  }
  console.log(`issue-1944 tester adversarial self-test: PASS (${reversions.length} reversions)`);
}

if (process.argv.includes("--self-test")) {
  selfTest();
} else {
  const failures = check(readFiles());
  if (failures.length > 0) {
    console.error("I-1944-STAY-LIFECYCLE-ADVERSARIAL violated:");
    failures.forEach((failure) => console.error(`- ${failure}`));
    process.exit(1);
  }
  console.log("I-1944-STAY-LIFECYCLE-ADVERSARIAL: PASS");
}
