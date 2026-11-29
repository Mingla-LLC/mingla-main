/**
 * Issue #4637 — provider text is never the streaming authority by itself.
 *
 * This module turns arbitrary provider chunks into owner-visible units and
 * holds the first unit that the end-of-turn claim check could rewrite.  The
 * durable, fully guarded assistant message remains canonical.
 */
import { replyClaimsCompletion, statusKindsInText } from "./ariClaimCheck.ts";
import { lintAriCopy, softenAriHeadings } from "./agentCopyLint.ts";
import {
  type AriKnownSlots,
  checkAnswerShape,
  preserveOwnerUncertainty,
} from "./ariAnswerShape.ts";
import { emitOwnerText } from "./ariOwnerEmit.ts";

export type AriSseEventName =
  | "meta"
  | "activity"
  | "text_delta"
  | "hold"
  | "text_reset"
  | "final"
  | "error";

export interface AriStreamUnitSplit {
  units: string[];
  remainder: string;
}

/**
 * Split only at a complete sentence or line boundary. Whitespace belongs to
 * the unit before it so concatenated deltas reproduce the provider prefix.
 */
export function splitAriStreamUnits(
  input: string,
  options: { flush?: boolean } = {},
): AriStreamUnitSplit {
  const units: string[] = [];
  let remainder = input;
  while (remainder.length > 0) {
    const newline = remainder.indexOf("\n");
    const sentence = /[.!?](?:["'’”)}\]]*)[ \t]+/.exec(remainder);
    const sentenceEnd = sentence?.index === undefined
      ? -1
      : sentence.index + sentence[0].length;
    const newlineEnd = newline < 0 ? -1 : newline + 1;
    const boundary = newlineEnd >= 0 &&
        (sentenceEnd < 0 || newlineEnd <= sentenceEnd)
      ? newlineEnd
      : sentenceEnd;
    if (boundary <= 0) break;
    units.push(remainder.slice(0, boundary));
    remainder = remainder.slice(boundary);
  }
  if (options.flush && remainder.length > 0) {
    units.push(remainder);
    remainder = "";
  }
  return { units, remainder };
}

const MONEY = /(?:[$€£₦¥₹]\s*\d|\b(?:USD|EUR|GBP|NGN|JPY|INR)\s*\d)/i;
const PERCENT = /\b\d+(?:\.\d+)?\s*%/;
const BUSINESS_COUNT =
  /\b\d[\d,]*(?:\.\d+)?\s+(?:tickets?|orders?|bookings?|guests?|attendees?|buyers?|members?|events?|sales?|discounts?|codes?|hosts?|businesses?|venues?|listings?)\b/i;
const CERTAIN_STATUS =
  /\b(?:is|are|was|were|has been|have been)\s+(?:available|unavailable|cancelled|canceled|closed|open|live|active|inactive|approved|published|sold out)\b/i;

/** A conservative sentence-level mirror of the whole-reply truth guard. */
export function ariStreamClaimRisk(
  unit: string,
  writeObjects: readonly string[] = [],
): boolean {
  const text = unit.trim();
  if (!text) return false;
  if (replyClaimsCompletion(text) || statusKindsInText(text).size > 0) {
    return true;
  }
  if (
    MONEY.test(text) || PERCENT.test(text) || BUSINESS_COUNT.test(text) ||
    CERTAIN_STATUS.test(text)
  ) {
    return true;
  }
  const lower = text.toLocaleLowerCase("en-US");
  return writeObjects.some((object) => {
    const candidate = object.trim().toLocaleLowerCase("en-US");
    return candidate.length >= 2 && lower.includes(candidate);
  });
}

export function encodeAriSseEvent(
  event: AriSseEventName,
  data: unknown,
): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export interface AriStreamTruthGateResult {
  released: string;
  replacesStreamed: boolean;
  held: boolean;
}

/**
 * The gate releases safe completed units immediately. Once one unit needs the
 * whole-reply claim check, it and every later unit remain private until the
 * caller supplies the canonical checked reply to `finish`.
 */
export class AriStreamTruthGate {
  #buffer = "";
  #released = "";
  #pendingSeparator = "";
  #held = false;
  #holdSent = false;
  #index = 0;
  #ownerText: string;
  #hasActionEvidence: boolean;
  #knownSlots: AriKnownSlots | undefined;
  #writeObjects: readonly string[];
  readonly #onDelta: (index: number, text: string) => void;
  readonly #onHold: () => void;

  constructor(args: {
    ownerText?: string;
    hasActionEvidence?: boolean;
    knownSlots?: AriKnownSlots;
    writeObjects?: readonly string[];
    onDelta: (index: number, text: string) => void;
    onHold: () => void;
  }) {
    this.#ownerText = args.ownerText ?? "";
    this.#hasActionEvidence = args.hasActionEvidence === true;
    this.#knownSlots = args.knownSlots;
    this.#writeObjects = args.writeObjects ?? [];
    this.#onDelta = args.onDelta;
    this.#onHold = args.onHold;
  }

  get releasedText(): string {
    return this.#released;
  }

  get held(): boolean {
    return this.#held;
  }

  /** Add canonical turn context before the first provider unit is released. */
  updateContext(args: {
    ownerText?: string;
    hasActionEvidence?: boolean;
    knownSlots?: AriKnownSlots;
    writeObjects?: readonly string[];
  }): void {
    if (args.ownerText !== undefined) this.#ownerText = args.ownerText;
    if (args.hasActionEvidence !== undefined) {
      this.#hasActionEvidence = args.hasActionEvidence;
    }
    if (args.knownSlots !== undefined) this.#knownSlots = args.knownSlots;
    if (args.writeObjects !== undefined) this.#writeObjects = args.writeObjects;
  }

  push(chunk: string): void {
    if (!chunk) return;
    this.#buffer += chunk;
    const split = splitAriStreamUnits(this.#buffer);
    this.#buffer = split.remainder;
    for (const unit of split.units) this.#consider(unit);
  }

  #consider(unit: string): void {
    if (!unit) return;
    const leading = unit.match(/^\s*/)?.[0] ?? "";
    const trailing = unit.match(/\s*$/)?.[0] ?? "";
    const coreEnd = Math.max(leading.length, unit.length - trailing.length);
    const core = unit.slice(leading.length, coreEnd);
    if (!core) {
      this.#pendingSeparator += unit;
      return;
    }
    const softened = softenAriHeadings(core);
    const lint = lintAriCopy(softened);
    const ownerSafe = emitOwnerText("stream_chunk", softened, {
      fallback: "",
      surface: "ari_stream_unit",
    });
    const candidate =
      `${this.#released}${this.#pendingSeparator}${leading}${ownerSafe}`.trim();
    const ownerGuarded = preserveOwnerUncertainty({
      ownerText: this.#ownerText,
      answerText: candidate,
      hasActionEvidence: this.#hasActionEvidence,
    });
    const answerShapeIssue = checkAnswerShape({
      text: candidate,
      knownSlots: this.#knownSlots,
    });
    const changedBySafety = !lint.ok || ownerSafe !== softened.trim() ||
      ownerGuarded !== candidate || answerShapeIssue !== null;
    if (
      this.#held || changedBySafety ||
      ariStreamClaimRisk(ownerSafe, this.#writeObjects)
    ) {
      this.#held = true;
      if (!this.#holdSent) {
        this.#holdSent = true;
        this.#onHold();
      }
      return;
    }
    // Whitespace after this unit is not released until the next safe unit.
    // The final reply trims provider tail whitespace, and a held next unit
    // must keep its preceding space private with it.
    const released = `${this.#pendingSeparator}${leading}${ownerSafe}`;
    this.#pendingSeparator = trailing;
    this.#released += released;
    this.#onDelta(++this.#index, released);
  }

  finish(canonical: string): AriStreamTruthGateResult {
    // Do not release the provider's final partial sentence before the whole
    // reply has passed the canonical guards. It is represented by the checked
    // suffix below.
    this.#buffer = "";
    const replacesStreamed = !canonical.startsWith(this.#released);
    if (!replacesStreamed) {
      const checkedSuffix = canonical.slice(this.#released.length);
      if (checkedSuffix) {
        this.#released += checkedSuffix;
        this.#onDelta(++this.#index, checkedSuffix);
      }
    }
    return {
      released: this.#released,
      replacesStreamed,
      held: this.#held,
    };
  }
}
