import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { color, space, type } from "../../constants/designSystem";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
import { TurnoutCompactCard } from "./TurnoutCompactCard";
import { useTurnoutIntel } from "./TurnoutIntelContext";

export interface PrePublishGateSheetProps {
  visible: boolean;
  onClose: () => void;
  onPublish: () => void;
}

/**
 * #1742 experience publish sheet. #4856 Spec Amendment 2: the host headcount
 * block (the headcount question, chips, custom number, skip)
 * is gone — Ari works out guests per session itself. The sheet shows the same
 * compact card as the review step, above "Publish now".
 */
export const PrePublishGateSheet: React.FC<PrePublishGateSheetProps> = ({
  visible,
  onClose,
  onPublish,
}) => {
  const intel = useTurnoutIntel();
  if (intel === null) return null;
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      snapPoint="full"
      testID="experience-prepublish-intelligence"
    >
      <View style={styles.root}>
        <Text style={styles.eyebrow}>MINGLA INTELLIGENCE</Text>
        <Text style={styles.title}>A quick turnout read</Text>
        <TurnoutCompactCard
          testID="experience-gate-card"
          trackShown={false}
          onBeforeNavigate={onClose}
          onOpenReport={(open) => {
            onClose();
            requestAnimationFrame(open);
          }}
        />
        <View style={styles.actions}>
          <Button
            label="Publish now"
            variant="primary"
            size="lg"
            onPress={onPublish}
            style={styles.action}
          />
        </View>
      </View>
    </Sheet>
  );
};
const styles = StyleSheet.create({
  root: {
    paddingHorizontal: space[6],
    paddingBottom: space[7],
    gap: space[4],
  },
  eyebrow: { ...type.label, color: color.text3 },
  title: { ...type.h1, color: color.text1 },
  actions: { flexDirection: "row", gap: space[2], marginTop: space[4] },
  action: { flex: 1 },
});
export default PrePublishGateSheet;
