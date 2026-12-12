// @ts-nocheck — Deno-runtime source-contract suite; app-mobile's tsc sweep has no Deno globals.
//
// Issue #4832 — Android Back on a friend's profile opened from a chat closed
// the app, and leaving the profile landed on the chat list instead of the chat.
// The hook and the return resolver are exercised behaviourally in
// components/profile/__tests__/issue_4832_friend_profile_back.render.test.tsx;
// this suite pins the WIRING so a revert of any call site fails CI.
//
// FAILS-ON-REVERT: the profile's useAndroidBack removed; a host mounting the
// profile without onBack; the chat no longer naming itself in returnTo; the
// app shell's back no longer reopening the chat; the on-screen back and
// hardware Back taking different paths.

const root = new URL("../../../", import.meta.url);
const read = (path: string) => Deno.readTextFile(new URL(path, root));
const strip = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const HOSTS = [
  "app/index.tsx",
  "src/screens/Event/ConsumerEventDetailScreen.tsx",
  "src/screens/Trip/ConsumerTripDetailScreen.tsx",
  "src/screens/Experience/ConsumerExperienceDetailScreen.tsx",
];

function mounts(source: string): string[] {
  const out: string[] = [];
  const re = /<ViewFriendProfileScreen\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const end = source.indexOf("/>", m.index);
    assert(end > m.index, "unterminated <ViewFriendProfileScreen");
    out.push(source.slice(m.index, end));
  }
  return out;
}

Deno.test("#4832 the profile registers Android Back with its own onBack", async () => {
  const screen = strip(await read("src/components/profile/ViewFriendProfileScreen.tsx"));
  assert(/import \{ useAndroidBack \} from '\.\.\/\.\.\/hooks\/useAndroidBack';/.test(screen), "imports useAndroidBack");
  assert(/useAndroidBack\(onBack\);/.test(screen), "Back calls the same onBack as the on-screen back");
  const hook = strip(await read("src/hooks/useAndroidBack.ts"));
  assert(/Platform\.OS !== "android"/.test(hook), "Android only");
  assert(/BackHandler\.addEventListener\("hardwareBackPress", \(\) => \{\s*handlerRef\.current\(\);\s*return true;/.test(hook),
    "the press calls the latest handler and is consumed");
  assert(/return \(\) => sub\.remove\(\);/.test(hook), "removed on unmount");
});

Deno.test("#4832 every host of the profile passes onBack", async () => {
  let total = 0;
  for (const path of HOSTS) {
    const source = strip(await read(path));
    const found = mounts(source);
    assert(found.length > 0, `${path} still mounts the profile`);
    for (const mount of found) {
      assert(/\bonBack=\{/.test(mount), `${path}: <ViewFriendProfileScreen> passes onBack`);
      total += 1;
    }
  }
  // A new host must be added to HOSTS (and pass onBack).
  const files: string[] = [];
  async function walk(dir: string) {
    for await (const entry of Deno.readDir(new URL(dir, root))) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory) {
        if (entry.name === "node_modules" || entry.name === "__tests__") continue;
        await walk(rel);
      } else if (entry.name.endsWith(".tsx") && !entry.name.startsWith("ViewFriendProfileScreen")) {
        files.push(rel);
      }
    }
  }
  await walk("src");
  await walk("app");
  for (const f of files) {
    const source = strip(await Deno.readTextFile(new URL(f, root)));
    if (mounts(source).length === 0) continue; // a comment that only names it
    assert(HOSTS.includes(f), `${f} mounts the profile; add it to HOSTS`);
  }
  assert(total >= HOSTS.length, "every host checked");
});

Deno.test("#4832 a profile opened from a chat reopens that chat on back", async () => {
  const page = strip(await read("src/components/ConnectionsPage.tsx"));
  assert(/onViewProfile=\{onNavigateToFriendProfile \? handleViewProfileFromChat : undefined\}/.test(page),
    "the chat's View profile names the open chat");
  assert(/onNavigateToFriendProfile\?\.\(friendUserId, \{ returnTo: chatReturnTarget\(\) \}\)/.test(page),
    "returnTo is the open chat");
  assert(/focus: "paired", returnTo: chatReturnTarget\(\)/.test(page), "the paired view from a chat also returns");
  assert(/return \{ conversationId, dmUserId \};/.test(page), "conversation id and, for a DM, the person");

  const index = strip(await read("app/index.tsx"));
  assert(/setFriendProfileReturnTo\(options\?\.returnTo \? \{ userId: friendUserId, returnTo: options\.returnTo \} : null\);/.test(index),
    "the shell keeps returnTo with the profile it belongs to");
  assert(/onBack=\{handleFriendProfileBack\}/.test(index), "one back path for the on-screen and hardware Back");
  assert(/action\?\.kind === 'conversation'\) \{\s*setDeepLinkParams\(\{ tab: 'messages', conversationId: action\.conversationId \}\);\s*setCurrentPage\('connections'\);/.test(index),
    "reopens the conversation through the messages deep link");
  assert(/action\?\.kind === 'dm'\) \{\s*setPendingOpenDmUserId\(action\.userId\);\s*setCurrentPage\('connections'\);/.test(index),
    "else reopens the DM");
  assert(/if \(!viewingFriendProfileId\) setFriendProfileReturnTo\(null\);/.test(index), "a closed profile drops its returnTo");
});
