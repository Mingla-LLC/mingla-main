/**
 * #4734 — a test-only FlatList for render suites of screens on the Host chat
 * kit. The default jest config maps react-native to a stub whose FlatList
 * renders nothing, so a screen test swaps this in (inside its own
 * jest.mock("react-native") factory) to see the rows, the list's top and
 * bottom and its empty state, in the order a person sees them (oldest at the
 * top; the inverted list is fed newest first). Every scroll call is recorded.
 */
import React from "react";

export interface ListProbeCall {
  method: "scrollToIndex" | "scrollToOffset" | "scrollToEnd";
  arg: unknown;
}

export const listProbeCalls: ListProbeCall[] = [];

type Renderable = React.ReactNode | React.ComponentType | null | undefined;

function node(value: Renderable): React.ReactNode {
  if (typeof value === "function") return React.createElement(value as React.ComponentType);
  return (value as React.ReactNode) ?? null;
}

export const RenderingFlatList = React.forwardRef(function RenderingFlatList(
  props: Record<string, unknown>,
  ref: React.Ref<unknown>,
): React.ReactElement {
  React.useImperativeHandle(ref, () => ({
    scrollToIndex: (arg: unknown) => listProbeCalls.push({ method: "scrollToIndex", arg }),
    scrollToOffset: (arg: unknown) => listProbeCalls.push({ method: "scrollToOffset", arg }),
    scrollToEnd: (arg: unknown) => listProbeCalls.push({ method: "scrollToEnd", arg }),
  }));
  const data = (props.data as unknown[] | undefined) ?? [];
  const renderItem = props.renderItem as (info: { item: unknown; index: number }) => React.ReactNode;
  const keyOf = props.keyExtractor as ((item: unknown, index: number) => string) | undefined;
  const inverted = props.inverted === true;
  const items = data.map((item, index) => (
    <React.Fragment key={keyOf ? keyOf(item, index) : String(index)}>{renderItem({ item, index })}</React.Fragment>
  ));
  // Inverted: the footer is the visual top and the header the visual bottom.
  const top = inverted ? props.ListFooterComponent : props.ListHeaderComponent;
  const bottom = inverted ? props.ListHeaderComponent : props.ListFooterComponent;
  return React.createElement(
    "FlatListProbe",
    { ...props, data: undefined },
    node(top as Renderable),
    data.length === 0 ? node(props.ListEmptyComponent as Renderable) : inverted ? items.reverse() : items,
    node(bottom as Renderable),
  );
});
