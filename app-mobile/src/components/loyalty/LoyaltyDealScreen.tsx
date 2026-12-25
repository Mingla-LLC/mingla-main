/**
 * #5022 — one program's deal in full, from this guest's own promise: what
 * counts, when it's full, what they get, how long they have, the days it can't
 * be used, and a change that's coming with its day. Nothing is left out.
 */
import React from "react";
import { StyleSheet, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import type { LoyaltyCurrency, LoyaltyDeal } from "@mingla/loyalty-contract";

import { useIsOnline, useLoyaltyCard } from "../../hooks/useLoyalty";
import { useReturnToStartOnSignOut } from "../../hooks/useReturnToStartOnSignOut";
import { useAppStore } from "../../store/appStore";
import { loyaltyDay } from "../../utils/loyaltyModel";
import { formatMoney } from "../../utils/programFormat";
import {
  LoyaltyFact,
  LoyaltyFreshness,
  LoyaltyLoading,
  LoyaltyMessage,
  LoyaltyNote,
  LoyaltyPage,
  LoyaltySignIn,
  LoyaltySection,
  useLoyaltyWords,
} from "./loyaltyParts";

function DealFacts({
  deal,
  currency,
  year,
  title,
}: {
  deal: LoyaltyDeal;
  currency: LoyaltyCurrency;
  year: number;
  title?: string;
}): React.ReactElement {
  const { t, locale } = useLoyaltyWords();
  const visits = deal.kind === "visits";
  const everything =
    deal.counts.all ||
    (deal.counts.eventIds.length === 0 && deal.counts.ticketTypeIds.length === 0);
  const facts: { label: string; value?: string; note?: string }[] = [];
  if (visits) {
    facts.push({ label: t("dealStamp"), value: t("dealStampValue") });
  } else {
    facts.push({
      label: t("dealSpend"),
      value: t("dealSpendValue", {
        money: formatMoney(deal.stepMinor ?? 0, currency, `${locale}-u-nu-latn`),
      }),
      note: t("dealSpendNote"),
    });
    if (deal.freeVisitPoints !== null && deal.freeVisitPoints > 0) {
      facts.push({ label: t("dealFree"), value: t("pointsCount", { n: deal.freeVisitPoints }) });
    }
  }
  facts.push({ label: t("dealCounts"), value: t(everything ? "countsAll" : "countsSome") });
  if (visits && deal.visitsNeeded !== null) {
    facts.push({ label: t("dealFull"), value: t("visitsCount", { n: deal.visitsNeeded }) });
  }
  for (const reward of deal.rewards) {
    facts.push({
      label: visits ? t("dealGet") : reward.title,
      value: visits ? reward.title : t("pointsCount", { n: reward.price ?? 0 }),
      note:
        reward.checkId && reward.swapTitle !== null
          ? t("confirmId", { swap: reward.swapTitle })
          : undefined,
    });
  }
  if (visits) {
    facts.push({ label: t("dealGoodFor"), value: t("goodForDays", { n: deal.rewardDays }) });
  }
  facts.push(
    deal.blackoutDays.length === 0
      ? { label: t("anyDay") }
      : {
          label: t("dealNotOn"),
          value: deal.blackoutDays.map((day) => loyaltyDay(day, locale, year)).join(", "),
        },
  );
  facts.push({ label: t(visits ? "dealLast" : "dealLastPoints"), value: t("lastValue") });
  return (
    <LoyaltySection title={title}>
      {facts.map((fact) => (
        <LoyaltyFact key={fact.label} {...fact} />
      ))}
    </LoyaltySection>
  );
}

export function LoyaltyDealScreen(): React.ReactElement {
  useReturnToStartOnSignOut();
  const { t, locale } = useLoyaltyWords();
  const router = useRouter();
  const params = useLocalSearchParams<{ cardId?: string | string[]; program?: string | string[] }>();
  const one = (value: string | string[] | undefined): string =>
    (Array.isArray(value) ? value[0] : value) ?? "";
  const userId = useAppStore((state) => state.user?.id ?? null);
  const online = useIsOnline();
  const query = useLoyaltyCard(userId, one(params.cardId));
  const card = query.data;
  const program =
    card?.programs.find((row) => row.programId === one(params.program)) ?? card?.programs[0];

  let body: React.ReactNode;
  if (card !== undefined && program !== undefined) {
    const year = new Date(card.now).getFullYear();
    body = (
      <View style={styles.pull}>
        <LoyaltyFreshness online={online} failed={query.isError} updatedAt={query.dataUpdatedAt} />
        <DealFacts deal={program.deal} currency={card.currency} year={year} />
        <View style={styles.locked}>
          <LoyaltyNote
            title={t("lockedTitle")}
            body={t(program.kind === "visits" ? "lockedVisits" : "lockedPoints", {
              brand: card.brandName,
            })}
          />
        </View>
        {program.change !== null ? (
          <DealFacts
            deal={program.change.deal}
            currency={card.currency}
            year={year}
            title={t("fromDate", { date: loyaltyDay(program.change.startsOn, locale, year) })}
          />
        ) : null}
      </View>
    );
  } else if (userId === null) {
    body = <LoyaltySignIn path={`/loyalty/${encodeURIComponent(one(params.cardId))}`} />;
  } else if (card !== undefined) {
    body = (
      <LoyaltyMessage
        title={t("goneTitle")}
        body={t("goneBody")}
        action={{ label: t("allCards"), onPress: () => router.replace("/loyalty" as never) }}
      />
    );
  } else if (query.isError || !online) {
    body = (
      <LoyaltyMessage
        title={t(online ? "errorTitle" : "offlineTitle")}
        body={t(online ? "errorBody" : "offlineBody")}
        action={{ label: t("retry"), onPress: () => void query.refetch() }}
      />
    );
  } else {
    body = <LoyaltyLoading label={t("loading")} />;
  }

  return (
    <LoyaltyPage
      title={
        program === undefined
          ? t("cardTitle")
          : t(program.kind === "visits" ? "visitsDeal" : "pointsDeal")
      }
      backTo="/loyalty"
      onRefresh={userId === null ? undefined : () => query.refetch()}
    >
      {body}
    </LoyaltyPage>
  );
}

const styles = StyleSheet.create({
  // The first section needs no space above it on this screen.
  pull: { marginTop: -20 },
  locked: { marginTop: 14 },
});
