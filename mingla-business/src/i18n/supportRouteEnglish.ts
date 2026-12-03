// #4734: the support route's own English words (its access-check failure, the
// "cannot open" line and the loader label), kept out of the bundle every Host
// app screen loads: only the support route imports this, so the words ride its
// own chunk. Other languages carry them in their lazy brandGroupMedia.json.
import english from "./locales/en/brandGroupMedia.json";
import routeEnglish from "./locales/en/supportRoute.json";

type Copy = Record<string, Record<string, string> | string>;

const copy = english as unknown as Copy;
const current = copy.chat;
copy.chat = { ...(typeof current === "object" ? current : {}), ...routeEnglish.chat };
