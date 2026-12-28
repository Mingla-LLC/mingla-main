/** #5022 — everyone collecting on this card: a list, a search, more pages. */
import React, { useEffect, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";

import { useLoyaltyPeople } from "../../../hooks/useLoyaltyHost";
import { ListGroup, ProgramButton, ProgramLoading, ProgramScreen } from "../../programs/ProgramKit";
import { useRefreshOnFocus } from "../../programs/useScreenLifecycle";
import { Avatar } from "../../ui/Avatar";
import { Button } from "../../ui/Button";
import { Input } from "../../ui/Input";
import { useFieldGrowth } from "../LoyaltyFields";
import { Note, Problem, Row, usePull } from "../LoyaltyPieces";
import { loyaltyHref, oneParam } from "../loyaltyRoutes";
import { count, localToday, loyaltyDay } from "../loyaltyWords";

const SEARCH_AFTER_MS = 300;
const HINT = "Search by name";
/** The search icon and its space. */
const ICON = 26;

export default function LoyaltyRegularsScreen(): React.ReactElement {
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const brandId = oneParam(params.id);
  const router = useRouter();
  const [text, setText] = useState("");
  const growth = useFieldGrowth(HINT, ICON);
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim().slice(0, 60)), SEARCH_AFTER_MS);
    return () => clearTimeout(timer);
  }, [text]);
  const query = useLoyaltyPeople(brandId, search);
  useRefreshOnFocus(query.refetch);
  const pull = usePull(query.refetch);
  const today = localToday();
  const rows = query.data?.pages.flatMap((page) => page.people) ?? [];

  return (
    <ProgramScreen
      title="Regulars"
      fallback={brandId ? loyaltyHref.card(brandId) : "/(tabs)/marketing"}
      {...pull}
      testID="loyalty-regulars-screen"
    >
      <Input
        value={text}
        onChangeText={setText}
        variant="search"
        maxFontSizeMultiplier={growth}
        placeholder={HINT}
        accessibilityLabel="Search regulars by name"
        clearable
        testID="loyalty-people-search"
      />
      {!query.data ? (
        query.isError ? (
          <Problem error={query.error} retry={() => void query.refetch()} />
        ) : (
          <ProgramLoading label="Loading your regulars" />
        )
      ) : rows.length === 0 ? (
        <Note testID="loyalty-people-empty">
          {search
            ? `Nobody called “${search}” is collecting.`
            : "Nobody’s collecting yet. A guest’s card starts the first time they’re checked in."}
        </Note>
      ) : (
        <>
          <ListGroup>
            {rows.map((person) => (
              <Row
                key={person.holderId}
                leading={<Avatar name={person.name} photo={person.photoUrl ?? undefined} size="row" />}
                title={person.name}
                detail={`${count(person.visits, "visit", "visits")}${person.lastVisitOn ? ` · last came ${loyaltyDay(person.lastVisitOn, today)}` : ""}`}
                tag={
                  person.rewardsReady > 0
                    ? { label: count(person.rewardsReady, "reward ready", "rewards ready"), tone: "done" }
                    : undefined
                }
                onPress={
                  brandId ? () => router.push(loyaltyHref.regular(brandId, person.holderId) as never) : undefined
                }
                testID={`loyalty-person-${person.holderId}`}
              />
            ))}
          </ListGroup>
          {query.isFetchNextPageError ? (
            <Note tone="stop" action={<ProgramButton wrapLabel label="Try again" onPress={() => void query.fetchNextPage()} />}>
              The next page didn’t load.
            </Note>
          ) : query.hasNextPage ? (
            <Button
              wrapLabel
              label="Show more"
              variant="secondary"
              size="lg"
              fullWidth
              loading={query.isFetchingNextPage}
              onPress={() => void query.fetchNextPage()}
              testID="loyalty-people-more"
            />
          ) : null}
        </>
      )}
    </ProgramScreen>
  );
}
