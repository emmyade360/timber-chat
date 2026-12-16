import { useEffect, useRef } from "react";
import { AccessibilityInfo, Animated, Easing, View } from "react-native";
import { T } from "./components";

/** "Connecting, please wait" with three softly pulsing dots. */
export default function ConnectingLine({ label = "Connecting, please wait", color = "#AEB7E0" }) {
  const dots = useRef([0, 1, 2].map(() => new Animated.Value(0.25))).current;

  useEffect(() => {
    let loop;
    AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (reduce) {
        dots.forEach((dot) => dot.setValue(1));
        return;
      }
      loop = Animated.loop(Animated.stagger(220, dots.map((dot) => Animated.sequence([
        Animated.timing(dot, { toValue: 1, duration: 420, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.timing(dot, { toValue: 0.25, duration: 420, easing: Easing.in(Easing.quad), useNativeDriver: true }),
      ]))));
      loop.start();
    });
    return () => loop?.stop();
  }, [dots]);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 2 }} accessible accessibilityLabel={label}>
      <T weight="semibold" style={{ color, fontSize: 14 }}>{label}</T>
      {dots.map((dot, i) => (
        <Animated.Text key={i} style={{ color, fontSize: 18, lineHeight: 18, opacity: dot }}>.</Animated.Text>
      ))}
    </View>
  );
}
