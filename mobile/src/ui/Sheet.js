// A bottom sheet: the message actions and pickers slide up from the bottom over
// a dimmed chat. Tapping the dim area or pressing Back closes it.
import { useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { T } from "./components";
import { colors } from "./theme";

export default function Sheet({ visible, onClose, title, children }) {
  const insets = useSafeAreaInsets();
  const [slide] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!visible) return undefined;
    let animation = null;
    slide.setValue(0);
    AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (reduce) return slide.setValue(1);
      animation = Animated.timing(slide, { toValue: 1, duration: 200, easing: Easing.out(Easing.cubic), useNativeDriver: true });
      animation.start();
    }).catch(() => slide.setValue(1));
    return () => animation?.stop();
  }, [visible, slide]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.scrim} onPress={onClose} accessibilityLabel="Close" accessibilityRole="button" />
      <Animated.View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 12) + 4, transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [260, 0] }) }] }]}>
        <View style={styles.grip} />
        {title ? <T weight="semibold" style={styles.title} numberOfLines={2}>{title}</T> : null}
        <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 420 }}>{children}</ScrollView>
      </Animated.View>
    </Modal>
  );
}

/** One row in a sheet: an icon, a label, and an optional note on the right. */
export function SheetRow({ icon, label, note, onPress, danger, Icon: IconComponent }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.field }]}>
      {IconComponent ? <IconComponent name={icon} size={20} color={danger ? colors.danger : colors.ink} /> : null}
      <T weight="medium" style={{ fontSize: 15.5, flex: 1, color: danger ? colors.danger : colors.ink }}>{label}</T>
      {note ? <T style={{ fontSize: 13, color: colors.muted }}>{note}</T> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(11,18,54,0.35)" },
  sheet: { position: "absolute", left: 0, right: 0, bottom: 0, backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: 10, paddingHorizontal: 8 },
  grip: { alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: colors.line, marginBottom: 8 },
  title: { fontSize: 13, color: colors.muted, paddingHorizontal: 14, paddingBottom: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 14, minHeight: 52, borderRadius: 14 },
});
