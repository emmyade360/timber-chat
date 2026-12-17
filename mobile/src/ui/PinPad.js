// Four dots and a number pad, for unlocking the app and for choosing a PIN.
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Pressable, StyleSheet, View } from "react-native";
import { PIN_LENGTH } from "../core/appLock.js";
import { T } from "./components";
import Icon from "./Icon";
import { colors } from "./theme";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "back"];

const clock = (ms) => {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/**
 * `onComplete(pin)` runs when the fourth digit is typed and resolves to
 * `{ ok }` or `{ ok: false, error?, waitMs? }`. A refused PIN shakes the dots and
 * clears them; `waitMs` disables the pad with a countdown.
 */
export default function PinPad({ title, subtitle, onComplete, initialWaitMs = 0, initialError = null, footer }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const [waitUntil, setWaitUntil] = useState(() => (initialWaitMs ? Date.now() + initialWaitMs : 0));
  const [now, setNow] = useState(Date.now);
  const [shake] = useState(() => new Animated.Value(0));
  const reduce = useRef(false);

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then((on) => { reduce.current = on; }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!waitUntil) return undefined;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= waitUntil) {
        setWaitUntil(0);
        setError(null);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [waitUntil]);

  const waiting = waitUntil > now;

  const refuse = (message, waitMs) => {
    setPin("");
    setError(message);
    if (waitMs) {
      setNow(Date.now());
      setWaitUntil(Date.now() + waitMs);
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    if (reduce.current) return;
    shake.setValue(0);
    Animated.sequence([10, -10, 7, -7, 0].map((toValue) => Animated.timing(shake, { toValue, duration: 55, useNativeDriver: true }))).start();
  };

  const press = async (key) => {
    if (busy || waiting) return;
    Haptics.selectionAsync().catch(() => {});
    if (key === "back") {
      setPin((current) => current.slice(0, -1));
      return;
    }
    const next = (pin + key).slice(0, PIN_LENGTH);
    setPin(next);
    setError(null);
    if (next.length < PIN_LENGTH) return;
    setBusy(true);
    try {
      const result = await onComplete(next);
      if (result?.ok) return;
      refuse(result?.error || "That PIN isn't right.", result?.waitMs);
    } finally {
      setBusy(false);
    }
  };

  const message = waiting ? `Too many tries. Try again in ${clock(waitUntil - now)}.` : error;
  return (
    <View style={styles.root}>
      <View style={styles.top}>
        <T weight="heavy" style={styles.title}>{title}</T>
        {subtitle ? <T style={styles.subtitle}>{subtitle}</T> : null}
        <Animated.View style={[styles.dots, { transform: [{ translateX: shake }] }]} accessibilityLabel={`${pin.length} of ${PIN_LENGTH} digits entered`}>
          {Array.from({ length: PIN_LENGTH }, (_, index) => (
            <View key={index} style={[styles.dot, index < pin.length && styles.dotOn, !!message && !waiting && styles.dotError]} />
          ))}
        </Animated.View>
        <T style={[styles.message, !message && { opacity: 0 }]} accessibilityLiveRegion="polite">{message || " "}</T>
      </View>
      <View style={styles.pad}>
        {KEYS.map((key, index) => (key === "" ? <View key={index} style={styles.key} /> : (
          <Pressable key={index} onPress={() => press(key)} disabled={busy || waiting}
            accessibilityRole="button" accessibilityLabel={key === "back" ? "Delete" : key}
            style={({ pressed }) => [styles.key, key !== "back" && styles.keyFace, pressed && styles.keyPressed, (busy || waiting) && { opacity: 0.4 }]}>
            {key === "back" ? <Icon name="back" color={colors.ink} /> : <T weight="semibold" style={styles.digit}>{key}</T>}
          </Pressable>
        )))}
      </View>
      {footer || null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "space-between", paddingHorizontal: 24, paddingBottom: 12 },
  top: { alignItems: "center", gap: 10, paddingTop: 32 },
  title: { fontSize: 24, letterSpacing: -0.3, color: colors.ink, textAlign: "center" },
  subtitle: { fontSize: 15, color: colors.muted, textAlign: "center", lineHeight: 21 },
  dots: { flexDirection: "row", gap: 18, marginTop: 18 },
  dot: { width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: colors.faint },
  dotOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  dotError: { borderColor: colors.danger },
  message: { minHeight: 20, fontSize: 14, color: colors.danger, textAlign: "center" },
  pad: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignSelf: "center", width: 288, rowGap: 14 },
  key: { width: 80, height: 80, borderRadius: 40, alignItems: "center", justifyContent: "center" },
  keyFace: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  keyPressed: { backgroundColor: colors.accentSoft },
  digit: { fontSize: 28, color: colors.ink },
});
