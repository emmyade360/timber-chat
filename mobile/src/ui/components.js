import { useEffect, useState } from "react";
import { AccessibilityInfo, ActivityIndicator, Animated, Easing, Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Icon from "./Icon";
import { avatarColor, colors, fonts, radius } from "./theme";

export function MotionView({ children }) {
  const [progress] = useState(() => new Animated.Value(1));
  useEffect(() => {
    let active = true;
    const animate = (reduce) => {
      progress.stopAnimation();
      progress.setValue(1);
      if (!active || reduce) return;
      progress.setValue(0);
      Animated.timing(progress, { toValue: 1, duration: 180, easing: Easing.out(Easing.cubic), useNativeDriver: true, isInteraction: false }).start();
    };
    AccessibilityInfo.isReduceMotionEnabled().then((reduce) => { if (active) animate(reduce); }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", animate);
    return () => { active = false; sub.remove(); progress.stopAnimation(); };
  }, [progress]);
  return <Animated.View style={{ flex: 1, opacity: progress, transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) }] }}>{children}</Animated.View>;
}

export function Screen({ children, style, edges = ["top", "bottom"], background = colors.ground }) {
  return <SafeAreaView edges={edges} style={[{ flex: 1, backgroundColor: background }, style]}>{children}</SafeAreaView>;
}

export function T({ style, weight = "regular", ...props }) {
  return <Text {...props} style={[{ fontFamily: fonts[weight], color: colors.ink }, style]} />;
}

export function IconButton({ name, label, onPress, color = colors.ink, disabled }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} hitSlop={6}
      style={({ pressed }) => [styles.iconButton, pressed && { backgroundColor: colors.field }, disabled && { opacity: 0.4 }]}>
      <Icon name={name} color={color} />
    </Pressable>
  );
}

export function Header({ title, onBack, right, children }) {
  return (
    <View style={styles.header}>
      {onBack ? <IconButton name="back" label="Back" onPress={onBack} /> : <View style={{ width: 8 }} />}
      {children || <T weight="bold" style={styles.headerTitle} numberOfLines={1}>{title}</T>}
      <View style={styles.headerRight}>{right}</View>
    </View>
  );
}

export function Button({ label, onPress, variant = "primary", busy, disabled, style, small }) {
  const palette = {
    primary: { bg: colors.accent, fg: colors.onAccent },
    secondary: { bg: colors.field, fg: colors.ink },
    ghost: { bg: "transparent", fg: colors.accent },
    danger: { bg: colors.danger, fg: "#FFFFFF" },
    light: { bg: "#FFFFFF", fg: colors.accent },
    outline: { bg: "transparent", fg: "#FFFFFF", border: colors.nightDim },
  }[variant];
  return (
    <Pressable onPress={onPress} disabled={disabled || busy} accessibilityRole="button" accessibilityState={{ disabled: !!(disabled || busy), busy: !!busy }}
      style={({ pressed }) => [
        styles.button, small && styles.buttonSmall,
        { backgroundColor: palette.bg, borderColor: palette.border || "transparent", borderWidth: palette.border ? 1.5 : 0 },
        (disabled || busy) && { opacity: 0.55 }, pressed && { opacity: 0.85 }, style,
      ]}>
      {busy ? <ActivityIndicator color={palette.fg} /> : <T weight="bold" style={{ color: palette.fg, fontSize: small ? 15 : 17 }}>{label}</T>}
    </Pressable>
  );
}

export function Avatar({ name = "?", size = 52 }) {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: avatarColor(name), alignItems: "center", justifyContent: "center" }}>
      <T weight="bold" style={{ fontSize: size * 0.42, color: colors.ink }}>{name.slice(0, 1).toUpperCase()}</T>
    </View>
  );
}

export function Field({ label, error, hint, ...props }) {
  return (
    <View style={{ gap: 8 }}>
      {label ? <T weight="semibold" style={{ fontSize: 14 }}>{label}</T> : null}
      <TextInput placeholderTextColor={colors.faint} {...props}
        style={[styles.field, error && { borderColor: colors.danger }, props.style]} />
      {error ? <T style={{ fontSize: 13, color: colors.danger }}>{error}</T> : hint ? <T style={{ fontSize: 13, color: colors.muted }}>{hint}</T> : null}
    </View>
  );
}

export function Card({ children, style }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Row({ title, subtitle, right, onPress, danger, first }) {
  const content = (
    <View style={[styles.row, !first && { borderTopWidth: 1, borderTopColor: colors.line }]}>
      <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
        <T weight="semibold" style={{ fontSize: 15, lineHeight: 22, color: danger ? colors.danger : colors.ink }}>{title}</T>
        {subtitle ? <T style={{ fontSize: 13, lineHeight: 19, color: colors.muted }}>{subtitle}</T> : null}
      </View>
      {right}
    </View>
  );
  return onPress ? <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => pressed && { backgroundColor: colors.field }}>{content}</Pressable> : content;
}

export function Toggle({ value, onValueChange, label, disabled }) {
  return (
    <Switch value={value} disabled={disabled} onValueChange={onValueChange} accessibilityLabel={label}
      trackColor={{ false: colors.line, true: colors.accent }} thumbColor="#FFFFFF" />
  );
}

export function SectionLabel({ children }) {
  return <T weight="semibold" style={styles.section}>{children}</T>;
}

export function ConnectionDot({ status }) {
  return <View accessible accessibilityLabel={status === "online" ? "Connected" : "Connecting"} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
    <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: status === "online" ? colors.online : "#D39B16" }} />
  </View>;
}

const styles = StyleSheet.create({
  iconButton: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  header: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 8, minHeight: 60 },
  headerTitle: { flex: 1, fontSize: 22, marginLeft: 6 },
  headerRight: { flexDirection: "row", alignItems: "center" },
  button: { height: 54, borderRadius: radius.pill, alignItems: "center", justifyContent: "center", paddingHorizontal: 22 },
  buttonSmall: { height: 44, paddingHorizontal: 18 },
  field: {
    height: 52, borderRadius: radius.field, borderWidth: 1.5, borderColor: colors.accent, backgroundColor: colors.field,
    paddingHorizontal: 18, fontSize: 17, fontFamily: fonts.regular, color: colors.ink,
  },
  card: { borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 16, paddingHorizontal: 18, paddingVertical: 18, minHeight: 72 },
  section: { fontSize: 12, letterSpacing: 0.7, textTransform: "uppercase", color: colors.muted, paddingHorizontal: 6, marginBottom: 8 },
});
