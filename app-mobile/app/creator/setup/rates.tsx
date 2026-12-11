import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { creatorProgramService, type CreatorPackage } from '../../../src/services/creatorProgramService';
import { payoutService, payoutCountry } from '../../../src/services/payoutService';
import { programErrorMessage, programErrorText } from '../../../src/services/programResult';
import { FORMAT_INFO, currencySymbol, formatMoney, moneyInputValue, parseMoneyInput, platformLabel, type FormatInfo } from '../../../src/utils/programFormat';
import { SETUP_STATUS_KEY, goToNextStep, stepTitle } from '../../../src/components/creator/setupNav';
import { ProgramButton, ProgramCard, ProgramField, ProgramLoadError, ProgramLoading, ProgramNotice, ProgramPill, ProgramRow, ProgramScreen, ProgramSheet, programStyles as s } from '../../../src/components/programs/ProgramUi';
import { Chip } from '../../../src/components/programs/ProgramPickers';
import { RATES_NO_BANK, needsReprice, ratesCurrencyLine, ratesRepriceBanner } from '../../../src/components/creator/ratesCurrency';

const RATE_PLATFORMS = ['instagram', 'tiktok', 'youtube'] as const;
const TURNAROUND = [1, 2, 3, 5, 7, 14];
type Draft = { format: FormatInfo; price: string; platforms: string[]; turnaround: number; existing: CreatorPackage | null };

export default function CreatorRatesStep(): React.ReactElement {
  const router = useRouter();
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: SETUP_STATUS_KEY, queryFn: () => creatorProgramService.status() });
  const payout = useQuery({ queryKey: ['creator', 'payout'], queryFn: () => payoutService.status(), retry: 0 });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [priceError, setPriceError] = useState<string | null>(null);

  const packages = status.data?.packages ?? [];
  const byFormat = new Map(packages.map((p) => [p.format_key, p]));
  // #4842: the connected bank sets the one currency every rate is priced in. No chips, no draft choice.
  const bank = payout.data?.connected ? payoutCountry(payout.data.countryCode) : null;
  const bankCurrency = bank?.currency ?? null;
  const active = packages.filter((p) => p.active);
  const matched = bankCurrency ? active.filter((p) => !needsReprice(p, bankCurrency)) : [];
  const toReprice = bankCurrency ? active.filter((p) => needsReprice(p, bankCurrency)) : [];

  const open = (format: FormatInfo): void => {
    const existing = byFormat.get(format.key) ?? null;
    // A rate in another currency opens with an empty price in the bank's currency.
    const keepPrice = Boolean(existing && bankCurrency && !needsReprice(existing, bankCurrency));
    setDraft({
      format, existing,
      price: existing && keepPrice ? moneyInputValue(existing.price_minor, existing.currency) : '',
      platforms: existing?.platforms?.length ? existing.platforms : ['instagram'],
      turnaround: existing?.turnaround_days ?? 3,
    });
    setError(null); setPriceError(null);
  };

  const save = async (activeFlag = true): Promise<void> => {
    if (!draft || !bankCurrency) return;
    const minor = parseMoneyInput(draft.price, bankCurrency);
    if (activeFlag && minor === null) { setPriceError(`Enter a price above zero, like ${currencySymbol(bankCurrency)}300.`); return; }
    if (activeFlag && draft.platforms.length === 0) { setError('Pick at least one platform.'); return; }
    // Turning a rate off keeps its saved price and currency, so a rate in the wrong currency can always be stopped.
    const off = !activeFlag ? draft.existing : null;
    setBusy(true); setError(null);
    try {
      await creatorProgramService.savePackage({
        formatKey: draft.format.key, platforms: draft.platforms.length ? draft.platforms : ['instagram'],
        priceMinor: off ? off.price_minor : minor ?? 1,
        currency: off ? off.currency : bankCurrency, turnaroundDays: draft.turnaround,
        active: activeFlag,
      });
      await queryClient.invalidateQueries({ queryKey: ['creator'] });
      setDraft(null);
    } catch (e) {
      setError(programErrorText(e));
    } finally { setBusy(false); }
  };

  if (status.isLoading || payout.isLoading) return <ProgramScreen title={stepTitle('rates')}><ProgramLoading /></ProgramScreen>;
  if (status.isError) return <ProgramScreen title={stepTitle('rates')}><ProgramLoadError text={programErrorText(status.error)} onRetry={() => void status.refetch()} /></ProgramScreen>;
  // #4402: a rate needs a saved profile. Without one, Save rate used to fail
  // with nothing on screen; the step now says why and leads to the profile.
  if (!status.data?.profile) {
    return <ProgramScreen title={stepTitle('rates')}
      footer={<ProgramButton label="Go to your profile" onPress={() => router.push('/creator/setup/profile' as never)} />}>
      <ProgramNotice tone="warning" text={programErrorMessage('creator_profile_required')} />
    </ProgramScreen>;
  }
  // #4842: nothing can be priced until the bank, and so the currency, is known.
  if (!bankCurrency || !bank) {
    return <ProgramScreen title={stepTitle('rates')}
      footer={<ProgramButton label="Add your bank" onPress={() => router.push('/creator/setup/payout' as never)} />}>
      {payout.isError ? <ProgramLoadError text={programErrorText(payout.error)} onRetry={() => void payout.refetch()} /> : <ProgramNotice tone="warning" text={RATES_NO_BANK} />}
    </ProgramScreen>;
  }

  return <ProgramScreen title={stepTitle('rates')}
    footer={<ProgramButton label={matched.length ? 'Continue' : 'Set at least one rate'} disabled={matched.length === 0} onPress={() => void goToNextStep(router, queryClient, 'rates')} />}>
    <Text style={s.copy}>Your starting price per format. You can change it for each gig when you send interest.</Text>
    <Text style={s.small}>{ratesCurrencyLine(bank.name, bankCurrency)}</Text>
    {toReprice.length ? <ProgramNotice tone="warning" text={ratesRepriceBanner(bankCurrency)} /> : null}
    <ProgramCard>
      {FORMAT_INFO.map((f, i) => {
        const p = byFormat.get(f.key);
        const on = Boolean(p?.active);
        const reprice = Boolean(on && p && needsReprice(p, bankCurrency));
        return <ProgramRow key={f.key} title={f.name}
          subtitle={`${f.seconds[0]}–${f.seconds[1]}s${on && p && !reprice ? ` · ${p.platforms.map(platformLabel).join(', ')} · ${p.turnaround_days} day${p.turnaround_days === 1 ? '' : 's'}` : ''}`}
          value={reprice ? undefined : on && p ? formatMoney(p.price_minor, p.currency) : 'Not offered'}
          right={reprice ? <ProgramPill tone="warning" label={`Reprice in ${bankCurrency}`} /> : undefined}
          onPress={() => open(f)} isLast={i === FORMAT_INFO.length - 1} />;
      })}
    </ProgramCard>

    <ProgramSheet visible={draft !== null} onClose={() => setDraft(null)} title={draft?.format.name ?? ''} snapPoints={['88%']} busy={busy}
      footer={<View style={{ gap: 8 }}>
        {/* #4402: the save error sits beside Save rate, not below the fold. */}
        {error ? <ProgramNotice tone="error" text={error} /> : null}
        <ProgramButton label="Save rate" busy={busy} onPress={() => void save(true)} />
        {draft?.existing?.active ? <ProgramButton label="Stop offering this format" variant="ghost" disabled={busy} onPress={() => void save(false)} /> : null}
      </View>}>
      {draft ? <>
        <Text style={s.copy}>{draft.format.oneLine}</Text>
        <ProgramField inSheet label="Your price" prefix={currencySymbol(bankCurrency)} suffix={bankCurrency} value={draft.price}
          onChangeText={(v) => { setDraft({ ...draft, price: v.replace(/[^0-9.,]/g, '') }); setPriceError(null); }} keyboardType="decimal-pad" placeholder="300" error={priceError} />
        <Text style={s.fieldLabel}>Where you post it</Text>
        <View style={s.wrap}>{RATE_PLATFORMS.map((p) => <Chip key={p} label={platformLabel(p)} selected={draft.platforms.includes(p)}
          onPress={() => setDraft({ ...draft, platforms: draft.platforms.includes(p) ? draft.platforms.filter((x) => x !== p) : [...draft.platforms, p] })} />)}</View>
        <Text style={s.fieldLabel}>Turnaround after the shoot</Text>
        <View style={s.wrap}>{TURNAROUND.map((d) => <Chip key={d} label={`${d} day${d === 1 ? '' : 's'}`} selected={draft.turnaround === d} onPress={() => setDraft({ ...draft, turnaround: d })} />)}</View>
        <ProgramNotice text="Your price includes perpetual organic and paid-marketing rights for Mingla and the paying Host once your full Creator fee is released. You keep copyright." />
      </> : null}
    </ProgramSheet>
  </ProgramScreen>;
}
