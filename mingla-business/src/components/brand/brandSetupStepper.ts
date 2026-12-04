/**
 * #4420 B7 (spec 3.5) — brand setup on the shared clickable Stepper.
 * Pure: the steps the Stepper draws and the one step a press may reopen.
 */
import type { StepperStep } from "../ui/Stepper";
import {
  BRAND_SETUP_STEPS,
  type BrandSetupStep,
  type StripeSetupState,
} from "../../services/brandSetupCore";
import { BRAND_SETUP_COPY as C } from "./brandSetupCopy";

export const STEP_INDEX: Record<BrandSetupStep, number> = { name: 1, country: 2, pay: 3, done: 4 };

/**
 * #4420 B7 — the step a press on stepper index `index` may open, or null.
 * Only the flow's existing back path is reachable: Get paid → Bank country
 * while payments have not started (the same rule as Get paid's "Change"
 * button, `stripeState === "none"`). Forward moves stay on Continue; Name
 * is never reopened once the brand exists (Back on Bank country leaves).
 */
export function brandSetupStepperTarget(
  step: BrandSetupStep,
  stripeState: StripeSetupState | null,
  index: number,
): BrandSetupStep | null {
  if (step === "pay" && stripeState === "none" && index === STEP_INDEX.country - 1) return "country";
  return null;
}

/**
 * #4420 B7 — the four steps for the shared Stepper. A passed step the flow
 * cannot reopen is `locked` ("Saved"), so it is never a dead tap; the one
 * reopenable step stays `done` and pressable.
 */
export function brandSetupStepperSteps(
  step: BrandSetupStep,
  stripeState: StripeSetupState | null,
  /**
   * #4736 — a bank is attached (Nigeria: the server's bankConnected; card
   * rail: details submitted). Without one the rail never says "You're all
   * set" or marks Get paid "Saved".
   */
  bankAttached = true,
): StepperStep[] {
  const current = STEP_INDEX[step] - 1;
  return BRAND_SETUP_STEPS.map((s, index): StepperStep => {
    const label = s === "done" && !bankAttached ? C.stepNames.doneNoBank : C.stepNames[s];
    const base = { id: s, label };
    if (index >= current) return base;
    if (brandSetupStepperTarget(step, stripeState, index) !== null) return { ...base, state: "done" };
    const lockedReason = s === "pay" && !bankAttached ? C.common.noBank : C.common.saved;
    return { ...base, state: "locked", lockedReason };
  });
}

/** #4736 — whether setup may say a bank is attached (one rule for F4 and the rail). */
export function setupBankAttached(
  facts: { bankConnected: boolean; stripeState: StripeSetupState; provider: "stripe" | "paystack" } | null,
): boolean {
  if (facts === null) return false;
  return facts.provider === "paystack" ? facts.bankConnected : facts.bankConnected || facts.stripeState === "submitted";
}

