import { ActivityIndicator, Pressable, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Icon from "./Icon";
import { avatarColor, colors, fonts, radius } from "./theme";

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
      <View style={{ flex: 1, gap: 2 }}>
        <T style={{ fontSize: 16, color: danger ? colors.danger : colors.ink }}>{title}</T>
        {subtitle ? <T style={{ fontSize: 13, color: colors.muted }}>{subtitle}</T> : null}
      </View>
      {right}
    </View>
  );
  return onPress ? <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => pressed && { backgroundColor: colors.field }}>{content}</Pressable> : content;
}

export function Toggle({ value, onValueChange, label }) {
  return (
    <Switch value={value} onValueChange={onValueChange} accessibilityLabel={label}
      trackColor={{ false: colors.line, true: colors.accent }} thumbColor="#FFFFFF" />
  );
}

export function SectionLabel({ children }) {
  return <T weight="semibold" style={styles.section}>{children}</T>;
}

/** A thin line under the header while the socket is not connected. */
export function ConnectionNote({ status }) {
  if (status === "online") return null;
  return (
    <View style={styles.connection} accessibilityLiveRegion="polite">
      <T style={{ fontSize: 13, color: colors.muted }}>{status === "connecting" ? "Connecting…" : "Waiting for a connection. Messages will send when you're back."}</T>
    </View>
  );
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
  card: { borderRadius: radius.card, backgroundColor: colors.surface, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 18, paddingVertical: 14, minHeight: 56 },
  section: { fontSize: 12, letterSpacing: 0.7, textTransform: "uppercase", color: colors.muted, paddingHorizontal: 6, marginBottom: 8 },
  connection: { paddingHorizontal: 20, paddingVertical: 6, backgroundColor: colors.field },
});
