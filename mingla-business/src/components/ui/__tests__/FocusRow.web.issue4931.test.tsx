/** #4931 — on web the focused row is outlined and scrolled into view once; other rows are untouched. */
import React from "react";
import { Text } from "react-native";
import TestRenderer, { act } from "react-test-renderer";

import { FocusRow, useFocusRow } from "../FocusRow.web";

function List({ focusId, tick }: { focusId: string | null; tick: number }): React.ReactElement {
  const focus = useFocusRow(focusId);
  return (
    <>
      {["a", "b"].map((id) => (
        <FocusRow key={id} id={id} focus={focus}>
          <Text>{`${id}${tick}`}</Text>
        </FocusRow>
      ))}
    </>
  );
}

function render(focusId: string | null) {
  const scrollIntoView = jest.fn();
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<List focusId={focusId} tick={0} />, { createNodeMock: () => ({ scrollIntoView }) });
  });
  act(() => tree.update(<List focusId={focusId} tick={1} />));
  return { tree, scrollIntoView };
}

test("only the focused row is outlined, and it scrolls once across re-renders", () => {
  const { tree, scrollIntoView } = render("b");
  expect(tree.root.findAll((n) => n.props.testID === "focus-row-b").length).toBeGreaterThan(0);
  expect(tree.root.findAll((n) => n.props.testID === "focus-row-a")).toHaveLength(0);
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
});

test("with nothing to focus, nothing is wrapped or scrolled", () => {
  const { tree, scrollIntoView } = render(null);
  expect(tree.root.findAll((n) => typeof n.props.testID === "string")).toHaveLength(0);
  expect(scrollIntoView).not.toHaveBeenCalled();
});
