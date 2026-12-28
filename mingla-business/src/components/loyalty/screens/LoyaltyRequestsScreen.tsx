/** #5022 — guests who say a stamp is missing. Add the visit, or say it couldn't be found. */
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import type { LoyaltyRequest } from "@mingla/loyalty-contract";

import { space } from "../../../constants/designSystem";
import { latestOf, useAnswerLoyaltyRequest, useLoyaltyRequests } from "../../../hooks/useLoyaltyHost";
import { canTryAgain, LoyaltyRefusedError, loyaltyProblemWords } from "../../../services/loyaltyHostService";
import { Card, ListGroup, ProgramLoading, ProgramScreen, SectionLabel } from "../../programs/ProgramKit";
import { useRefreshOnFocus } from "../../programs/useScreenLifecycle";
import { Button } from "../../ui/Button";
import { wholeEnding } from "../../ui/Words";
import { loyaltyText, Note, Problem, Row, sayDone, usePull } from "../LoyaltyPieces";
import { loyaltyHref, oneParam } from "../loyaltyRoutes";
import { localToday, loyaltyDay } from "../loyaltyWords";

export default function LoyaltyRequestsScreen(): React.ReactElement {
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const brandId = oneParam(params.id);
  const query = useLoyaltyRequests(brandId);
  const answer = useAnswerLoyaltyRequest(brandId ?? "none");
  useRefreshOnFocus(query.refetch);
  const pull = usePull(query.refetch);
  const today = localToday();
  const list = latestOf(query);
  const open = list?.filter((row) => row.answer === null) ?? [];
  const done = list?.filter((row) => row.answer !== null) ?? [];

  /** After a refusal that settles it, the same answer isn't offered again. */
  const over = (request: LoyaltyRequest, reply: "added" | "not_found"): boolean =>
    answer.error !== null &&
    answer.variables.requestId === request.requestId &&
    !canTryAgain(answer.error) &&
    (answer.variables.answer === reply || (answer.error as LoyaltyRefusedError).code === "already_answered");

  const send = (request: LoyaltyRequest, reply: "added" | "not_found"): void =>
    answer.mutate(
      { requestId: request.requestId, answer: reply },
      { onSuccess: () => sayDone(reply === "added" ? "Visit added." : "They’ve been told.") },
    );

  return (
    <ProgramScreen
      title="Missing stamps"
      fallback={brandId ? loyaltyHref.card(brandId) : "/(tabs)/marketing"}
      {...pull}
      testID="loyalty-requests-screen"
    >
      {!list ? (
        query.isError ? (
          <Problem error={query.error} retry={() => void query.refetch()} />
        ) : (
          <ProgramLoading label="Loading what guests asked" />
        )
      ) : (
        <>
          {answer.error && !open.some((row) => row.requestId === answer.variables.requestId) ? (
            <Note testID="loyalty-request-settled">{loyaltyProblemWords(answer.error)}</Note>
          ) : null}
          {open.length === 0 ? <Note testID="loyalty-requests-empty">Nobody is waiting for an answer.</Note> : null}
          {open.map((request) => {
            const busy = answer.isPending && answer.variables.requestId === request.requestId;
            const failed = answer.error && answer.variables?.requestId === request.requestId ? answer.error : null;
            return (
              <Card key={request.requestId}>
                <Text style={loyaltyText.strong}>{request.name ?? "A guest"}</Text>
                <Text style={loyaltyText.soft}>
                  {wholeEnding(`Says they came on ${loyaltyDay(request.visitOn, today)}`)}
                </Text>
                {request.words ? <Text style={loyaltyText.body}>{wholeEnding(`“${request.words}”`)}</Text> : null}
                {failed ? <Note tone="stop">{loyaltyProblemWords(failed)}</Note> : null}
                <View style={styles.buttons}>
                  {over(request, "added") ? null : (
                    <Button
                      wrapLabel
                      label="Add the visit"
                      size="md"
                      loading={busy && answer.variables.answer === "added"}
                      disabled={answer.isPending}
                      onPress={() => send(request, "added")}
                      accessibilityLabel={`Add the visit for ${request.name ?? "this guest"}`}
                      testID="loyalty-request-add"
                    />
                  )}
                  {over(request, "not_found") ? null : (
                    <Button
                      wrapLabel
                      label="Couldn’t find it"
                      variant="secondary"
                      size="md"
                      loading={busy && answer.variables.answer === "not_found"}
                      disabled={answer.isPending}
                      onPress={() => send(request, "not_found")}
                      accessibilityLabel={`Couldn’t find the visit for ${request.name ?? "this guest"}`}
                      testID="loyalty-request-not-found"
                    />
                  )}
                </View>
              </Card>
            );
          })}
          {done.length > 0 ? (
            <>
              <SectionLabel>Answered</SectionLabel>
              <ListGroup>
                {done.map((request) => (
                  <Row
                    key={request.requestId}
                    title={request.name ?? "A guest"}
                    detail={loyaltyDay(request.visitOn, today)}
                    tag={
                      request.answer === "added"
                        ? { label: "Added", tone: "done" }
                        : { label: request.endedByClosing ? "Program ended" : "Not found", tone: "ended" }
                    }
                  />
                ))}
              </ListGroup>
            </>
          ) : null}
        </>
      )}
    </ProgramScreen>
  );
}

const styles = StyleSheet.create({
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[2], paddingTop: space[2] },
});
