/** #5022 — "Who came?" for an event where people weren't checked in. */
import React, { useState } from "react";
import { Text } from "react-native";
import { useLocalSearchParams } from "expo-router";
import type { LoyaltyAttendance } from "@mingla/loyalty-contract";

import { latestOf, useLoyaltyAttendance, useTickLoyaltyAttendance } from "../../../hooks/useLoyaltyHost";
import { loyaltyProblemWords } from "../../../services/loyaltyHostService";
import { ListGroup, ProgramButton, ProgramLoading, ProgramScreen, SectionLabel } from "../../programs/ProgramKit";
import { Button } from "../../ui/Button";
import { wholeEnding } from "../../ui/Words";
import { loyaltyText, Note, Problem, Row, sayDone } from "../LoyaltyPieces";
import { loyaltyHref, oneParam } from "../loyaltyRoutes";
import { count, localToday, loyaltyDay, people } from "../loyaltyWords";

type Guest = LoyaltyAttendance["guests"][number];
const canTick = (guest: Guest): boolean => guest.canStamp && !guest.stamped;

function whyNot(guest: Guest): string {
  if (guest.stamped) return guest.checkedIn ? "Checked in, and it counted" : "Ticked, and it counted";
  return "No Mingla account on this one, so nothing can land yet";
}

export default function LoyaltyCameScreen(): React.ReactElement {
  const params = useLocalSearchParams<{ id: string | string[]; eventId: string | string[] }>();
  const brandId = oneParam(params.id);
  const eventId = oneParam(params.eventId);
  const query = useLoyaltyAttendance(brandId, eventId);
  const tick = useTickLoyaltyAttendance(brandId ?? "none", eventId ?? "none");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const today = localToday();
  const list = latestOf(query);
  const open = list?.guests.filter(canTick) ?? [];
  const rest = list?.guests.filter((guest) => !canTick(guest)) ?? [];
  const chosen = open.filter((guest) => picked.has(guest.ref)).map((guest) => guest.ref);
  const all = open.length > 0 && chosen.length === open.length;

  const flip = (ref: string): void =>
    setPicked((now) => {
      const next = new Set(now);
      if (!next.delete(ref)) next.add(ref);
      return next;
    });

  return (
    <ProgramScreen
      title="Who came?"
      fallback={brandId ? loyaltyHref.card(brandId) : "/(tabs)/marketing"}
      refreshing={query.isRefetching}
      onRefresh={() => void query.refetch()}
      testID="loyalty-came-screen"
      footer={
        open.length > 0 ? (
          <Button
            wrapLabel
            label={chosen.length === 0 ? "Tick who came" : `${count(chosen.length, "person", "people")} came`}
            size="lg"
            fullWidth
            disabled={chosen.length === 0 || tick.isPending}
            loading={tick.isPending}
            onPress={() =>
              tick.mutate(chosen, {
                onSuccess: (answer) => {
                  setPicked(new Set());
                  sayDone(answer.added === 0 ? "Nothing new to add." : `${count(answer.added, "visit", "visits")} added.`);
                },
              })
            }
            testID="loyalty-came-save"
          />
        ) : undefined
      }
    >
      {!list ? (
        query.isError ? (
          <Problem error={query.error} retry={() => void query.refetch()} />
        ) : (
          <ProgramLoading label="Loading the guest list" />
        )
      ) : (
        <>
          <Text style={loyaltyText.strong}>{list.title}</Text>
          <Text style={loyaltyText.soft}>
            {wholeEnding(
              `${loyaltyDay(list.on, today)}. Tick who came by ${loyaltyDay(list.closesAt, today)} and their stamps land.`,
            )}
          </Text>
          {tick.error ? <Note tone="stop">{loyaltyProblemWords(tick.error)}</Note> : null}
          {list.guests.length === 0 ? <Note>Nobody was on the list for this one.</Note> : null}
          {list.guests.length > 0 && open.length === 0 ? (
            <Note testID="loyalty-came-done">Nobody is left to tick.</Note>
          ) : null}
          {open.length > 0 ? (
            <>
              {open.length > 1 ? (
                <ProgramButton
                  wrapLabel
                  label={all ? "Untick everyone" : `Tick all ${open.length.toLocaleString("en-US")}`}
                  onPress={() => setPicked(all ? new Set() : new Set(open.map((guest) => guest.ref)))}
                  testID="loyalty-came-all"
                />
              ) : null}
              <ListGroup>
                {open.map((guest) => (
                  <Row
                    key={guest.ref}
                    title={guest.name}
                    selected={picked.has(guest.ref)}
                    onPress={() => flip(guest.ref)}
                    testID={`loyalty-came-${guest.ref}`}
                  />
                ))}
              </ListGroup>
            </>
          ) : null}
          {rest.length > 0 ? (
            <>
              <SectionLabel>{`Nothing to do for ${people(rest.length)}`}</SectionLabel>
              <ListGroup>
                {rest.map((guest) => (
                  <Row key={guest.ref} title={guest.name} detail={whyNot(guest)} />
                ))}
              </ListGroup>
            </>
          ) : null}
        </>
      )}
    </ProgramScreen>
  );
}
