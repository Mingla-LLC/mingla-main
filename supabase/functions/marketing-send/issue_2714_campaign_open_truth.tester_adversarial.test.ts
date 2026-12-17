import { assert, assertEquals } from "jsr:@std/assert@1";

const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));

Deno.test("#2714 an unusable brand identity fails closed instead of falling back to apex", async () => {
  // #4928: the sender helper moved to _shared/email/brandCampaignSender.ts (shared with the
  // checkout reminders); the same rules are pinned there, and marketing-send must use it.
  const shared = await Deno.readTextFile(
    new URL("../_shared/email/brandCampaignSender.ts", import.meta.url),
  );
  const helperStart = shared.indexOf(
    "export function campaignSenderLocalPart(",
  );
  const helperEnd = shared.indexOf("\n}\n", helperStart) + 2;
  const helper = shared.slice(helperStart, helperEnd);

  assert(helperStart >= 0, "campaign sender local-part owner is missing");
  assert(
    !helper.includes('"team"'),
    "a fallback mailbox would hide invalid sender truth",
  );
  const { brandCampaignSender, campaignSenderLocalPart } = await import(
    "../_shared/email/brandCampaignSender.ts"
  );
  assertEquals(
    campaignSenderLocalPart("!!!"),
    "",
    "empty local parts must remain empty",
  );
  let threw = "";
  try {
    brandCampaignSender({ name: "!!!", slug: "!!!", contactEmail: null });
  } catch (e) {
    threw = e instanceof Error ? e.message : String(e);
  }
  assertEquals(threw, "campaign_sender_local_part_empty");

  const senderStart = shared.indexOf("export function brandCampaignSender(");
  const sender = shared.slice(senderStart);
  assert(sender.includes("campaign_sender_local_part_empty"));
  assert(shared.includes('"campaigns.usemingla.com"'));
  assertEquals(sender.includes("@usemingla.com"), false);
  assert(
    source.includes("brandCampaignSender({"),
    "marketing-send builds its From with the shared helper",
  );
  assertEquals(
    source.includes("function campaignSenderLocalPart("),
    false,
    "one copy only",
  );
});
