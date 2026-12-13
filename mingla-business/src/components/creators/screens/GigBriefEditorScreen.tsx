/**
 * #3872 — Hire a creator. Round 2 (approved M-brief1 / M-brief2 /
 * M-keyboard): two steps. Brief — goal, format, platforms, title and tall
 * public/private brief boxes with counters. Timing and pay — "Video needed
 * by" (date and time, required), "Shoot" (optional; The event day / Any day
 * before; blank lets the creator propose a time), city, creators, a money
 * field ("Pay each creator up to"), sales share and the standard marketing licence. The footer
 * total never overflows; the keyboard rule hides it while typing.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";

import { Button } from "../../../components/ui/Button";
import { Stepper, type StepperStep } from "../../../components/ui/Stepper";
import { useResponsiveLayout } from "../../../hooks/useResponsiveLayout";
import { DateField } from "../../../components/ui/DateField";
import { NumberStepper } from "../../../components/ui/NumberStepper";
import { ProgramSheet } from "../../../components/programs/ProgramSheet";
import { Input } from "../../../components/ui/Input";
import { TimeField } from "../../../components/programs/TimeField";
import {
  Chip,
  FieldError,
  ListGroup,
  ListRow,
  Muted,
  ProgramLoading,
  ProgramScreen,
  SectionLabel,
  Segmented,
  SheetBody,
} from "../../../components/programs/ProgramKit";
import { useProgramParams } from "../../../components/programs/useProgramParams";
import {
  FORMAT_EXAMPLES,
  PLATFORM_DELIVERABLES,
  PRIVATE_BRIEF_MAX,
  PUBLIC_BRIEF_MAX,
  briefFromGig,
  briefMaxSpend,
  briefServerErrors,
  emptyBrief,
  gigPayload,
  stepForErrors,
  validateBrief,
  validateBriefStep,
  type BriefErrors,
  type BriefForm,
  type BriefPlatform,
  type BriefStep,
  type ShootMode,
} from "../../../components/programs/gigBrief";
import { CREATOR_FORMATS } from "../../../services/creatorProgramContract";
import {
  creatorGigsService,
  fetchGigCities,
  type GigCity,
} from "../../../services/creatorGigsService";
import {
  fetchPromoteListing,
  matchCity,
  type PromoteListing,
} from "../../../services/promoteListingService";
import {
  bookingFeeMinor,
  briefLintMessage,
  formatName,
  groupCitiesByCountry,
  lintPublicBrief,
  minFeeHint,
  programErrorMessage,
  programMoney,
  shortDate,
  todayInZone,
  wholeCurrencyToMinor,
  zoneLabel,
} from "../../../utils/creatorProgramFormat";
import { formatCurrencyRound } from "../../../utils/currency";
import { blastHubHref } from "../../../components/marketing/marketingSubNavTabs";
import { color, radius, space } from "../../../constants/designSystem";
import { useUnsavedChangesGuard } from "../../../hooks/useUnsavedChangesGuard";
import { useAuth } from "../../../context/AuthContext";
import { showAlert } from "../../../components/ui/showAlert";
import { nextToastEntryId, useToastStore } from "../../../components/ui/toastStore";
import {
  BRIEF_DRAFT_RESTORED,
  BRIEF_DRAFT_SAVE_DELAY_MS,
  briefDraftKey,
  clearBriefDraft,
  loadBriefDraft,
  saveBriefDraft,
} from "../../../components/programs/gigBriefDraft";

/** #4453 — is the brief different from the one this screen opened with? */
export function briefChanged(form: BriefForm, opened: BriefForm | null): boolean {
  return opened !== null && JSON.stringify(form) !== JSON.stringify(opened);
}

const SHARE_OPTIONS = [5, 10, 15, 20] as const;
/** A tall brief box with its label and a character count under it. */
function BriefBox({
  value,
  onChange,
  placeholder,
  caption,
  max,
  minHeight,
  error,
  accessibilityLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  caption: string;
  max: number;
  minHeight: number;
  error?: string | null;
  accessibilityLabel: string;
}): React.ReactElement {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.boxWrap}>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={color.text3}
        multiline
        textAlignVertical="top"
        maxLength={max}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        accessibilityLabel={accessibilityLabel}
        style={[
          styles.box,
          { minHeight },
          focused && styles.boxFocused,
          error ? styles.boxError : null,
        ]}
      />
      <View style={styles.counterRow}>
        <Text style={styles.counter} numberOfLines={1}>
          {caption}
        </Text>
        <Text style={styles.counter}>{`${value.length} / ${max}`}</Text>
      </View>
      <FieldError message={error} />
    </View>
  );
}

export default function GigBriefEditor(): React.ReactElement {
  const router = useRouter();
  const { brandId, params, brand, currency } = useProgramParams(
    "listingKind",
    "listingId",
    "gigId",
    "fromGigId",
  );
  const listingKind = params.listingKind === "venue" ? "venue" : "event";
  const [listingId, setListingId] = useState(params.listingId ?? "");
  const [listing, setListing] = useState<PromoteListing | null>(null);
  const [cities, setCities] = useState<GigCity[]>([]);
  const [cityQuery, setCityQuery] = useState("");
  const [form, setForm] = useState<BriefForm>(emptyBrief);
  // #4453 — the brief as this screen opened it (empty, prefilled from the gig
  // being edited, or from "book again"): what "changed" is measured against.
  const [openedForm, setOpenedForm] = useState<BriefForm | null>(null);
  const [ready, setReady] = useState(false);
  const [touched, setTouched] = useState(false);
  const [serverErrors, setServerErrors] = useState<BriefErrors>({});
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<BriefStep>(1);
  const { isWideDesktop } = useResponsiveLayout();
  const [formatOpen, setFormatOpen] = useState(false);
  // #4844 — the zone the server reads typed times in (issue_4844_listing_zone):
  // the event's zone for an event listing, then the brand's default zone, then UTC.
  const timesZone =
    (listing?.kind === "event" ? listing.timezone : null) ||
    brand?.defaultTimezone ||
    "UTC";
  // #4844 follow-up — "today" is the listing's day, the same day gig_save
  // checks the shoot window against, never the device's day.
  const today = todayInZone(timesZone);
  const editingGigId = params.gigId ?? null;
  // #4720 — the device draft: its key once the brief has loaded, and the
  // write waiting for the save delay (form null = the draft should go).
  const userId = useAuth().user?.id ?? null;
  const [draftKey, setDraftKey] = useState<string | null>(null);
  const pendingDraft = useRef<{ key: string; form: BriefForm | null } | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      const sourceGigId = params.gigId ?? params.fromGigId;
      const [home, nextCities] = await Promise.all([
        sourceGigId
          ? creatorGigsService.hostHome(brandId).catch(() => null)
          : Promise.resolve(null),
        fetchGigCities().catch(() => [] as GigCity[]),
      ]);
      if (!active) return;
      const source = home?.gigs.find((gig) => gig.id === sourceGigId) ?? null;
      const nextListingId = source?.listing_id ?? params.listingId ?? "";
      const nextListing = nextListingId
        ? await fetchPromoteListing(
            source?.listing_kind ?? listingKind,
            nextListingId,
          ).catch(() => null)
        : null;
      if (!active) return;
      const opened = ((): BriefForm => {
        if (source) {
          const prefill = briefFromGig(source, currency);
          // Book again starts fresh dates; edit keeps them.
          return params.gigId
            ? prefill
            : {
                ...prefill,
                videoDueDay: "",
                videoDueTime: "",
                shootMode: "open",
                shootDay: "",
                shootTime: "",
              };
        }
        const base = emptyBrief();
        return {
          ...base,
          cityId:
            matchCity(nextCities, nextListing?.cityName ?? null)?.id ?? null,
        };
      })();
      // #4720 — a draft left on this device for this brief comes back.
      const key = briefDraftKey({
        userId,
        brandId,
        listingKind: source?.listing_kind ?? listingKind,
        listingId: nextListingId,
        gigId: params.gigId ?? null,
      });
      const draft = key ? await loadBriefDraft(key, opened) : null;
      if (!active) return;
      const restored = draft !== null && briefChanged(draft, opened);
      setCities(nextCities);
      setListingId(nextListingId);
      setListing(nextListing);
      setForm(restored && draft !== null ? draft : opened);
      setOpenedForm(opened);
      setDraftKey(key);
      setReady(true);
      if (restored) {
        const id = nextToastEntryId();
        useToastStore.getState().upsert({
          id,
          kind: "info",
          message: BRIEF_DRAFT_RESTORED,
          onDismiss: () => useToastStore.getState().remove(id),
          testID: "gig-brief-draft-restored",
        });
      }
    })();
    return () => {
      active = false;
    };
    // Load once per screen open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brandId]);

  // #4720 — write the draft a moment after the last change (or remove it once
  // the brief is back to how it opened), and write anything pending on leave.
  const flushDraft = useCallback((): Promise<void> => {
    const pending = pendingDraft.current;
    pendingDraft.current = null;
    if (pending === null) return Promise.resolve();
    return pending.form
      ? saveBriefDraft(pending.key, pending.form)
      : clearBriefDraft(pending.key);
  }, []);
  useEffect(() => {
    if (!ready || draftKey === null) return undefined;
    pendingDraft.current = {
      key: draftKey,
      form: briefChanged(form, openedForm) ? form : null,
    };
    const timer = setTimeout(() => void flushDraft(), BRIEF_DRAFT_SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [ready, draftKey, form, openedForm, flushDraft]);
  useEffect(() => () => void flushDraft(), [flushDraft]);
  const discardDraft = (): void => {
    pendingDraft.current = null;
    if (draftKey !== null) void clearBriefDraft(draftKey);
  };

  const update = <K extends keyof BriefForm>(key: K, value: BriefForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    // A server answer is about what was sent; editing anything clears it.
    setServerErrors({});
  };

  const payMinor = wholeCurrencyToMinor(form.payText, currency);
  const ctx = useMemo(
    () => ({
      currency,
      today,
      eventDay: listing?.kind === "event" ? listing.startDay : null,
      brandName: brand?.displayName,
      brandSlug: brand?.slug,
      listingTitle: listing?.title,
    }),
    [currency, today, listing?.kind, listing?.startDay, brand?.displayName, brand?.slug, listing?.title],
  );
  const errors: BriefErrors = {
    ...(touched ? validateBriefStep(step, form, ctx, payMinor) : {}),
    ...serverErrors,
  };
  const liveLint = lintPublicBrief(form.briefPublic, {
    brandName: brand?.displayName,
    brandSlug: brand?.slug,
    listingTitle: listing?.title,
  });
  const fee = payMinor ?? 0;
  const shareOn = form.goal === "sell" && form.salesShare;
  const maxSpend = briefMaxSpend({
    payMinor,
    slots: form.slots,
    bookingFeeMinor: bookingFeeMinor(fee),
    shareLabel: shareOn ? `${form.salesSharePercent}%` : null,
    money: (minor) => programMoney(minor, currency),
  });
  const currencyGlyph = formatCurrencyRound(0, currency).replace(/[0\s.,]/g, "");

  const next = () => {
    setTouched(true);
    if (Object.keys(validateBriefStep(1, form, ctx, payMinor)).length > 0) return;
    setTouched(false);
    setStep(2);
  };

  const post = async () => {
    setTouched(true);
    setServerErrors({});
    const found = validateBrief(form, ctx, payMinor);
    if (Object.keys(found).length > 0) {
      setStep(stepForErrors(found));
      return;
    }
    if (!listingId) return;
    setBusy(true);
    try {
      const result = await creatorGigsService.saveGig(
        gigPayload({
          form,
          ctx,
          payMinor,
          brandId,
          listingKind: listing?.kind ?? listingKind,
          listingId,
          gigId: editingGigId,
        }),
      );
      if (!result.ok) {
        const mapped = briefServerErrors(result);
        setServerErrors(mapped);
        setStep(stepForErrors(mapped));
        return;
      }
      const gigId = result.id ?? editingGigId;
      discardDraft();
      if (gigId)
        router.replace(`/brand/${brandId}/creators/${gigId}/interest` as never);
      else router.back();
    } catch (error) {
      setServerErrors({
        form: programErrorMessage(
          error,
          "We couldn't post this gig. Check the details and try again.",
        ),
      });
    } finally {
      setBusy(false);
    }
  };

  // #4453 — a brief with unsaved writing holds a brand switch (the same screen
  // for another brand would open empty and this brief would be gone, unsaid).
  // #4720 — Close (and Android back) asks first: keep editing, discard, or
  // keep a draft on this device. Step 2's Back still returns to step 1.
  const dirty = ready && briefChanged(form, openedForm);
  const leave = (): void => {
    if (router.canGoBack()) router.back();
    else router.replace(blastHubHref("creators") as never);
  };
  const requestLeave = (): void => {
    if (!dirty) {
      leave();
      return;
    }
    showAlert(
      "Leave this brief?",
      "Save a draft on this device to finish later, or discard your changes.",
      [
        { text: "Keep editing", style: "cancel" },
        {
          text: "Discard",
          style: "destructive",
          onPress: () => {
            discardDraft();
            leave();
          },
        },
        {
          text: "Save draft",
          onPress: async () => {
            await flushDraft();
            leave();
          },
        },
      ],
    );
  };
  const onBack = step === 2 ? () => setStep(1) : requestLeave;
  useUnsavedChangesGuard({
    dirty,
    onRequestLeave: onBack,
    hardwareBack: true,
  });

  const togglePlatform = (platform: BriefPlatform) =>
    update(
      "platforms",
      form.platforms.includes(platform)
        ? form.platforms.filter((item) => item !== platform)
        : [...form.platforms, platform],
    );
  const setShootMode = (mode: ShootMode) =>
    setForm((current) => ({
      ...current,
      shootMode: current.shootMode === mode ? "open" : mode,
      shootDay: mode === "day" ? current.shootDay : "",
      shootTime: mode === "day" ? current.shootTime : "",
    }));

  const listingChip = listing
    ? [listing.title, listing.startDay ? shortDate(listing.startDay) : null]
        .filter(Boolean)
        .join(" · ")
    : null;

  // #4420 spec 3.5: the brief is a two-step wizard on the clickable Stepper.
  // It reuses the existing per-step validator (validateBriefStep) and adds no
  // rule: step 2 is reachable once step 1 validates; pressing it runs next().
  const stepOneValid = Object.keys(validateBriefStep(1, form, ctx, payMinor)).length === 0 && Boolean(listingId);
  const firstStepError = touched ? Object.values(errors).find((m): m is string => typeof m === "string" && m.length > 0) : undefined;
  const briefSteps: StepperStep[] = [
    { id: "brief", label: "Brief", ...(step === 1 && firstStepError ? { state: "error" as const, firstError: firstStepError } : {}) },
    { id: "timing", label: "Timing and pay", ...(step === 2 && firstStepError ? { state: "error" as const, firstError: firstStepError } : {}) },
  ];
  const onBriefStepPress = (index: number): void => {
    if (index === 0) setStep(1);
    else if (step === 1) next();
  };
  const briefStepper = (
    <Stepper
      layout={isWideDesktop ? "list" : "chips"}
      steps={briefSteps}
      currentIndex={step - 1}
      furthestValidIndex={stepOneValid || step === 2 ? 1 : 0}
      onStepPress={onBriefStepPress}
      sheetTitle={editingGigId ? "Edit gig" : "Hire a creator"}
      testID="gig-brief-steps"
    />
  );

  return (
    <ProgramScreen
      desktopWidth="detail"
      title={editingGigId ? "Edit gig" : "Hire a creator"}
      leading={step === 1 ? "close" : "back"}
      onBack={onBack}
      fallback={blastHubHref("creators")}
      footer={
        ready ? (
          step === 1 ? (
            <Button
              fullWidth
              size="lg"
              label="Next: timing and pay"
              disabled={!listingId}
              onPress={next}
            />
          ) : (
            <View style={styles.footer}>
              <View style={styles.spendRow}>
                <Text style={styles.spendLabel}>Most you’ll spend</Text>
                <Text
                  style={styles.spendValue}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                >
                  {maxSpend ?? "Set pay first"}
                </Text>
              </View>
              <FieldError
                message={
                  errors.form ??
                  (touched &&
                  Object.keys(validateBrief(form, ctx, payMinor)).length > 0
                    ? "Fix the highlighted fields to post."
                    : null)
                }
              />
              <Button
                fullWidth
                size="lg"
                label={editingGigId ? "Save changes" : "Post gig"}
                loading={busy}
                disabled={busy || !listingId}
                onPress={() => void post()}
              />
            </View>
          )
        ) : undefined
      }
      overlay={
        <ProgramSheet
          visible={formatOpen}
          onClose={() => setFormatOpen(false)}
          snapPoint="full"
        >
          <SheetBody title="Format">
            <Muted>A proven structure creators can price consistently.</Muted>
            <ListGroup>
              {CREATOR_FORMATS.map((item) => (
                <ListRow
                  key={item.key}
                  title={item.name}
                  subtitle={FORMAT_EXAMPLES[item.key]}
                  chevron={false}
                  right={
                    form.formatKey === item.key ? (
                      <Text style={styles.check}>Selected</Text>
                    ) : undefined
                  }
                  onPress={() => {
                    update("formatKey", item.key);
                    setFormatOpen(false);
                  }}
                />
              ))}
            </ListGroup>
          </SheetBody>
        </ProgramSheet>
      }
    >
      {/* #4420 wizard template: desktop is the 280 step list beside the
          720 form; the phone has the step chips above the form. */}
      <View style={isWideDesktop ? styles.wizardWide : styles.wizardStack}>
      {ready ? (
        <View style={isWideDesktop ? styles.wizardRail : null}>{briefStepper}</View>
      ) : null}
      <View style={isWideDesktop ? styles.wizardForm : styles.wizardStack}>
      {!ready ? (
        <ProgramLoading />
      ) : step === 1 ? (
        <>
          {listingChip ? (
            <View style={styles.listingChip}>
              <Text style={styles.listingChipText} numberOfLines={1}>
                {listingChip}
              </Text>
            </View>
          ) : (
            <FieldError message="Open this from Blast › Creators and pick what creators promote." />
          )}
          <Segmented
            fill
            options={
              [
                ["sell", "Sell tickets"],
                ["seen", "Get seen"],
              ] as const
            }
            value={form.goal}
            onChange={(goal) => update("goal", goal)}
          />
          <Text style={styles.tiny}>
            {form.goal === "sell"
              ? "Fixed fee plus a share of each sale from their link."
              : "Fixed fee for the video. Results show views and clicks."}
          </Text>
          <ListGroup>
            <ListRow
              compact
              title={formatName(form.formatKey)}
              subtitle={FORMAT_EXAMPLES[form.formatKey]}
              onPress={() => setFormatOpen(true)}
              accessibilityLabel={`Format: ${formatName(form.formatKey)}. Change format`}
            />
          </ListGroup>
          <View style={styles.chips}>
            {(Object.keys(PLATFORM_DELIVERABLES) as BriefPlatform[]).map(
              (platform) => (
                <Chip
                  key={platform}
                  label={PLATFORM_DELIVERABLES[platform].label}
                  selected={form.platforms.includes(platform)}
                  onPress={() => togglePlatform(platform)}
                />
              ),
            )}
          </View>
          <FieldError message={errors.platforms} />
          <Input
            value={form.title}
            onChangeText={(value) => update("title", value)}
            placeholder="Title, e.g. Rooftop night out"
            accessibilityLabel="Gig title"
            error={errors.title ?? null}
          />
          <BriefBox
            value={form.briefPublic}
            onChange={(value) => update("briefPublic", value)}
            placeholder="What should the creator film? Keep names, links and handles out."
            caption="Public brief · seen before hiring"
            max={PUBLIC_BRIEF_MAX}
            minHeight={140}
            accessibilityLabel="Public brief"
            error={
              errors.briefPublic ??
              (liveLint.length > 0 ? briefLintMessage(liveLint) : null)
            }
          />
          <BriefBox
            value={form.briefPrivate}
            onChange={(value) => update("briefPrivate", value)}
            placeholder="Who to ask for at the door, parking, what to avoid"
            caption="Private brief · hired creators only"
            max={PRIVATE_BRIEF_MAX}
            minHeight={110}
            accessibilityLabel="Private brief"
            error={errors.briefPrivate}
          />
        </>
      ) : (
        <>
          <SectionLabel>Video needed by</SectionLabel>
          <View style={styles.pair}>
            <View style={styles.pairDate}>
              <DateField
                label="Date"
                value={form.videoDueDay}
                onChangeValue={(value) => update("videoDueDay", value)}
                accessibilityLabel="Video needed by date"
                min={today}
                timeZone={timesZone}
                placeholder="Choose"
                hasError={Boolean(errors.videoDue)}
              />
            </View>
            <TimeField
              label="Time"
              value={form.videoDueTime}
              onChangeValue={(value) => update("videoDueTime", value)}
              accessibilityLabel="Video needed by time"
              hasError={Boolean(errors.videoDue)}
            />
          </View>
          <FieldError message={errors.videoDue} />
          <Muted>{`Times are ${zoneLabel(timesZone)}.`}</Muted>

          <View style={styles.labelRow}>
            <SectionLabel>Shoot</SectionLabel>
            <Text style={styles.optional}>Optional</Text>
          </View>
          <View style={styles.pair}>
            <View style={styles.pairDate}>
              <DateField
                label="Date"
                value={
                  form.shootMode === "day"
                    ? form.shootDay
                    : form.shootMode === "event_day"
                      ? (ctx.eventDay ?? "")
                      : ""
                }
                onChangeValue={(value) =>
                  setForm((current) => ({
                    ...current,
                    shootMode: value ? "day" : "open",
                    shootDay: value,
                  }))
                }
                accessibilityLabel="Shoot date"
                min={today}
                timeZone={timesZone}
                placeholder={form.shootMode === "any_before" ? "Any day before" : "Creator suggests"}
                hasError={Boolean(errors.shoot)}
              />
            </View>
            <TimeField
              label="Time"
              value={form.shootMode === "day" ? form.shootTime : ""}
              onChangeValue={(value) =>
                setForm((current) => ({
                  ...current,
                  shootTime: value,
                  shootMode: current.shootMode === "event_day" && ctx.eventDay ? "day" : current.shootMode,
                  shootDay: current.shootMode === "event_day" && ctx.eventDay ? ctx.eventDay : current.shootDay,
                }))
              }
              accessibilityLabel="Shoot time"
              placeholder="Any"
            />
          </View>
          <View style={styles.chips}>
            {ctx.eventDay ? (
              <Chip
                label="The event day"
                selected={form.shootMode === "event_day"}
                onPress={() => setShootMode("event_day")}
              />
            ) : null}
            <Chip
              label="Any day before"
              selected={form.shootMode === "any_before"}
              onPress={() => setShootMode("any_before")}
            />
          </View>
          {form.shootMode === "open" ? (
            <Text style={styles.tiny}>
              Left blank, the creator suggests a shoot time and you approve it.
            </Text>
          ) : null}
          <FieldError message={errors.shoot} />
          <Text style={styles.fieldLabel}>Shoot city</Text>
          {cities.length > 8 ? (
            <Input
              value={cityQuery}
              onChangeText={setCityQuery}
              placeholder="Search cities or countries"
              accessibilityLabel="Search shoot cities"
            />
          ) : null}
          {(() => {
            // #4402 (H23) — grouped by country, the listing's country first.
            const mine = cities.find((city) => city.id === form.cityId)?.country;
            const groups = groupCitiesByCountry(cities, cityQuery, mine);
            if (groups.length === 0) {
              return <Muted>No cities match that search.</Muted>;
            }
            return groups.map((group) => (
              <View key={group.country} style={styles.cityGroup}>
                <Text style={styles.tiny}>{group.country}</Text>
                <View style={styles.chips}>
                  {group.cities.map((city) => (
                    <Chip
                      key={city.id}
                      label={city.name}
                      selected={form.cityId === city.id}
                      onPress={() => update("cityId", city.id)}
                    />
                  ))}
                </View>
              </View>
            ));
          })()}
          <FieldError message={errors.city} />

          <SectionLabel>Deal</SectionLabel>
          <NumberStepper
            label="Creators to hire"
            value={form.slots}
            min={1}
            max={10}
            onChange={(value) => update("slots", value)}
          />
          <FieldError message={errors.slots} />
          <Text style={styles.fieldLabel}>Pay each creator up to</Text>
          <View style={[styles.money, errors.pay ? styles.boxError : null]}>
            <Text style={styles.moneyGlyph}>{currencyGlyph || currency}</Text>
            <TextInput
              value={
                form.payText ? Number(form.payText).toLocaleString("en-US") : ""
              }
              onChangeText={(value) =>
                update("payText", value.replace(/[^0-9]/g, ""))
              }
              keyboardType="number-pad"
              placeholder="300"
              placeholderTextColor={color.text3}
              accessibilityLabel={`Pay each creator up to, in ${currency}`}
              style={styles.moneyInput}
            />
          </View>
          <Text style={styles.tiny}>Creators see this as the most the gig pays.</Text>
          {minFeeHint(currency, payMinor) ? (
            <Text style={styles.tiny}>{minFeeHint(currency, payMinor)}</Text>
          ) : null}
          <FieldError message={errors.pay} />
          {form.goal === "sell" ? (
            <>
              <ListGroup>
                <ListRow
                  compact
                  title="Share of each sale"
                  subtitle="Paid from each sale through their link"
                  chevron={false}
                  right={
                    <Chip
                      label={form.salesShare ? "On" : "Off"}
                      selected={form.salesShare}
                      onPress={() => update("salesShare", !form.salesShare)}
                      accessibilityLabel={
                        form.salesShare
                          ? "Turn sales share off"
                          : "Turn sales share on"
                      }
                    />
                  }
                />
              </ListGroup>
              {form.salesShare ? (
                <View style={styles.chips}>
                  {SHARE_OPTIONS.map((percent) => (
                    <Chip
                      key={percent}
                      label={`${percent}%`}
                      selected={form.salesSharePercent === percent}
                      onPress={() => update("salesSharePercent", percent)}
                    />
                  ))}
                </View>
              ) : null}
            </>
          ) : null}
          <ListGroup>
            <ListRow
              compact
              title="Marketing rights"
              subtitle="After the full Creator fee is released, your brand and Mingla may reuse, edit and advertise with the approved video worldwide, forever. The Creator keeps copyright."
              chevron={false}
            />
          </ListGroup>
        </>
      )}
      </View>
      </View>
    </ProgramScreen>
  );
}

const styles = StyleSheet.create({
  wizardStack: { gap: 12 },
  wizardWide: { flexDirection: "row", alignItems: "flex-start", gap: 24 },
  wizardRail: { width: 280, flexShrink: 0 },
  wizardForm: { flex: 1, minWidth: 0, maxWidth: 720, gap: 12 },
  footer: { gap: space[1] },
  spendRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: space[4],
  },
  spendLabel: { color: color.text2, fontSize: 13 },
  spendValue: {
    color: color.text1,
    fontSize: 15,
    fontWeight: "800",
    flexShrink: 1,
    textAlign: "right",
  },
  stepCount: { color: color.text2, fontSize: 13, fontWeight: "600" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  cityGroup: { gap: space[1] },
  fieldLabel: { color: color.text2, fontSize: 13, fontWeight: "600" },
  tiny: { color: color.text3, fontSize: 12, lineHeight: 16 },
  optional: { color: color.text3, fontSize: 12 },
  labelRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-end",
  },
  check: { color: color.success, fontWeight: "700", fontSize: 13 },
  listingChip: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    height: 32,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tile,
  },
  listingChipText: { color: color.text1, fontSize: 13, fontWeight: "700" },
  boxWrap: { gap: 6 },
  box: {
    color: color.text1,
    fontSize: 15,
    lineHeight: 21,
    padding: 14,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  boxFocused: { borderColor: color.lineStrong },
  boxError: { borderColor: color.danger },
  counterRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: space[2],
  },
  counter: { color: color.text3, fontSize: 12, flexShrink: 1 },
  pair: { flexDirection: "row", gap: space[2] },
  pairDate: { flex: 1.4 },
  money: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    paddingHorizontal: 14,
    gap: 6,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  moneyGlyph: { color: color.text2, fontSize: 17, fontWeight: "700" },
  moneyInput: {
    flex: 1,
    color: color.text1,
    fontSize: 17,
    fontWeight: "700",
    paddingVertical: space[2],
  },
});
