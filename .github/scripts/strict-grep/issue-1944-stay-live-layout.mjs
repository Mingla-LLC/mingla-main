#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

// #4691: the Stay workspace is retired; hotels open in the venue layout. The
// live/not-live layout now lives in the Overview readiness card (hidden once
// live, Publish in the card on desktop and pinned on phone) and Settings ›
// Stay rules (an in-flow save inside the venue Settings scroll).
const paths = {
  card: "mingla-business/src/components/stay/StayReadinessCard.tsx",
  rules: "mingla-business/src/components/stay/StayRulesSettings.tsx",
  actionBar: "mingla-business/src/components/stay/StayActionBar.tsx",
  renderTest:
    "mingla-business/src/components/stay/__tests__/stayManagerUx.issue1532.render.test.tsx",
  jestConfig: "mingla-business/jest.issue1532.render.cjs",
};

function need(source, token, label, failures) {
  if (!source.includes(token)) failures.push(`${label}: missing ${token}`);
}

function forbid(source, token, label, failures) {
  if (source.includes(token)) failures.push(`${label}: forbidden ${token}`);
}

export function check(files) {
  const failures = [];
  const card = files.card ?? "";
  const rules = files.rules ?? "";
  const actionBar = files.actionBar ?? "";
  const renderTest = files.renderTest ?? "";
  const jestConfig = files.jestConfig ?? "";

  for (const token of [
    'settings?.booking_state === "active" && liveSupply',
    "} else if (!isActive) {",
    'testID="stay-readiness-grid"',
    "isWideDesktop ? (\n          <View style={styles.publishRow}>",
    "!isWideDesktop &&\n    !isActive &&",
    'testID="stay-overview-action-bar"',
    'testID="stay-publish"',
  ]) {
    need(card, token, "Stay lifecycle/layout card", failures);
  }
  forbid(
    card,
    'label={isActive ? "Stay is live" : "Publish Stay"}',
    "live Stay publish pseudo-action",
    failures,
  );
  need(rules, 'testID="stay-settings-save"', "Stay rules in-flow save", failures);
  forbid(rules, "<StayActionBar", "Stay rules in-flow save", failures);
  forbid(rules, "<ScrollView", "Stay rules in-flow save (the venue Settings scroll owns it)", failures);

  for (const token of [
    'position: "absolute"',
    "useSafeAreaInsets",
    "useKeyboardIsVisible",
    "if (keyboardVisible) return null",
    "paddingBottom: insets.bottom + space[4]",
  ]) {
    need(actionBar, token, "native/narrow pinned action contract", failures);
  }

  for (const token of [
    "<StayReadiness",
    'const tree = await mount(<StayRulesSettings venueId="v" />);',
    'testID === "stay-settings-summary"',
  ]) {
    need(renderTest, token, "issue #1944 render proof", failures);
  }
  need(
    jestConfig,
    "stayManagerUx.issue1532.render.test.tsx",
    "issue #1944 CI-wired Jest registration",
    failures,
  );

  return failures;
}

function readFiles() {
  return Object.fromEntries(
    Object.entries(paths).map(([key, relative]) => [
      key,
      fs.readFileSync(path.join(root, relative), "utf8"),
    ]),
  );
}

function selfTest() {
  const valid = readFiles();
  const baseline = check(valid);
  if (baseline.length > 0) {
    throw new Error(`baseline invalid:\n${baseline.join("\n")}`);
  }
  const reversions = [
    ["card", "} else if (!isActive) {", "} else {", "} else if (!isActive) {"],
    ["card", 'testID="stay-overview-action-bar"', "", 'testID="stay-overview-action-bar"'],
    ["rules", "  return (\n    <View style={styles.root}", "  return (\n    <ScrollView style={styles.root}", "<ScrollView"],
    [
      "actionBar",
      "if (keyboardVisible) return null",
      "",
      "if (keyboardVisible) return null",
    ],
    ["renderTest", 'const tree = await mount(<StayRulesSettings venueId="v" />);', "", "<StayRulesSettings venueId="],
  ];
  for (const [key, from, to, expected] of reversions) {
    const broken = { ...valid, [key]: valid[key].replace(from, to) };
    if (!check(broken).some((failure) => failure.includes(expected))) {
      throw new Error(`true-source reversion escaped: ${expected}`);
    }
  }
  console.log(
    `issue-1944 Stay live layout self-test: PASS (${reversions.length} reversions)`,
  );
}

if (process.argv.includes("--self-test")) {
  selfTest();
} else {
  const failures = check(readFiles());
  if (failures.length > 0) {
    console.error("I-1944-STAY-LIVE-LAYOUT violated:");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
  }
  console.log(
    "I-1944-STAY-LIVE-LAYOUT: PASS (lifecycle, desktop flow, native pin, render proof)",
  );
}
