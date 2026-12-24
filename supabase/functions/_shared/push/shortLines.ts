// #4931: each kind's short line, in the person's language. The English line sits beside the kind's
// link in ./kinds; ./shortLines has one file per language, keyed by that English line.
// Edo (bin) has no file yet, so it shows the English line: nobody here can vouch for its words.
import { pushKind } from "./pushKinds.ts";
import ar from "./shortLines/ar.ts";
import bn from "./shortLines/bn.ts";
import de from "./shortLines/de.ts";
import el from "./shortLines/el.ts";
import es from "./shortLines/es.ts";
import fr from "./shortLines/fr.ts";
import ha from "./shortLines/ha.ts";
import he from "./shortLines/he.ts";
import hi from "./shortLines/hi.ts";
import id from "./shortLines/id.ts";
import ig from "./shortLines/ig.ts";
import it from "./shortLines/it.ts";
import ja from "./shortLines/ja.ts";
import ko from "./shortLines/ko.ts";
import ms from "./shortLines/ms.ts";
import nl from "./shortLines/nl.ts";
import pl from "./shortLines/pl.ts";
import pt from "./shortLines/pt.ts";
import ro from "./shortLines/ro.ts";
import ru from "./shortLines/ru.ts";
import sv from "./shortLines/sv.ts";
import th from "./shortLines/th.ts";
import tr from "./shortLines/tr.ts";
import uk from "./shortLines/uk.ts";
import vi from "./shortLines/vi.ts";
import yo from "./shortLines/yo.ts";
import zh from "./shortLines/zh.ts";

export const SHORT_LINES: Record<string, Record<string, string>> = {
  ar, bn, de, el, es, fr, ha, he, hi, id, ig, it, ja, ko, ms, nl, pl, pt, ro, ru, sv, th, tr, uk, vi, yo, zh,
};

export function shortLineIn(kind: string, language: string): string | null {
  const english = pushKind(kind).short;
  return SHORT_LINES[language]?.[english] ?? (english || null);
}
