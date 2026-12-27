/**
 * #4931 R4-1 — Ari's message box, with the cards and notes over it. When they
 * do not all fit (a setup card at the largest text), what is over the box
 * scrolls in the room there is, and the box stays whole above the phone's own
 * bar and above the keyboard.
 */
import React from "react";
import { Platform, ScrollView, StyleSheet, View, type LayoutChangeEvent } from "react-native";

export const ComposerColumn: React.FC<{
  above: React.ReactNode;
  onLayout: (event: LayoutChangeEvent) => void;
  children: React.ReactNode;
}> = ({ above, onLayout, children }) => (
  <View style={styles.column} onLayout={onLayout}>
    {Platform.OS === "web" ? above : (
      <ScrollView style={styles.above} keyboardShouldPersistTaps="handled" testID="ari-composer-above">
        {above}
      </ScrollView>
    )}
    {children}
  </View>
);

const styles = StyleSheet.create({
  column: { width: "100%", flexShrink: 1, minHeight: 0 },
  above: { flexGrow: 0, flexShrink: 1 },
});
