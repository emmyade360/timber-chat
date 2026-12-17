// The constellation tree forming, on a gentle four-second loop (the website's
// hero motion): stars spark in and settle, the branches draw, the trunk grows,
// the top star twinkles, then it fades and begins again. Transforms and opacity
// only, so Android runs it on the UI thread. Reduced motion shows the still logo.
import { useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Easing, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import Logo, { TREE, starPath } from "./Logo";
import { colors } from "./theme";

const LOOP_MS = 4200;
/** Where each lower star sparks before it flies into place, in logo units. */
const FROM = [[-46, -34], [44, -40], [-40, 30], [6, 44], [42, 26]];

function Star({ x, y, r, color, style }) {
  return (
    <Animated.View pointerEvents="none" style={[{ position: "absolute", left: x - r, top: y - r, width: r * 2, height: r * 2 }, style]}>
      <Svg width={r * 2} height={r * 2} viewBox={`${-r} ${-r} ${r * 2} ${r * 2}`}>
        <Path d={starPath(0, 0, r)} fill={color} />
      </Svg>
    </Animated.View>
  );
}

export default function TreeLoader({ size = 112, color = colors.accent }) {
  // Held in state, not a ref: the value is created once and read while rendering.
  const [t] = useState(() => new Animated.Value(0));
  const [still, setStill] = useState(null);

  useEffect(() => {
    let loop;
    AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      setStill(reduce);
      if (reduce) return;
      loop = Animated.loop(Animated.timing(t, { toValue: 1, duration: LOOP_MS, easing: Easing.linear, useNativeDriver: true }));
      loop.start();
    });
    return () => loop?.stop();
  }, [t]);

  if (still === null) return <View style={{ width: size, height: size }} />;
  if (still) return <Logo size={size} color={color} />;

  const k = size / 120;
  const at = (input, output) => t.interpolate({ inputRange: input, outputRange: output, extrapolate: "clamp" });
  const p = ([x, y]) => [x * k, (y + 2.5) * k]; // match Logo's centring
  const fade = at([0, 0.86, 0.96, 1], [1, 1, 0, 0]);

  const lines = TREE.lines.map(([a, b], i) => {
    const [x1, y1] = p(a);
    const [x2, y2] = p(b);
    const thick = 6 * k;
    return (
      <Animated.View key={`l${i}`} pointerEvents="none" style={{
        position: "absolute", left: x1, top: y1 - thick / 2, width: Math.hypot(x2 - x1, y2 - y1), height: thick,
        borderRadius: thick / 2, backgroundColor: color, transformOrigin: "left center",
        transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }, { scaleX: at([0, 0.4 + i * 0.01, 0.56 + i * 0.01, 1], [0.001, 0.001, 1, 1]) }],
      }} />
    );
  });

  const nodes = TREE.nodes.map((node, i) => {
    const [x, y] = p(node);
    const [dx, dy] = FROM[i];
    return (
      <Animated.View key={`n${i}`} pointerEvents="none" style={{
        position: "absolute", left: 0, top: 0, width: size, height: size,
        transform: [
          { translateX: at([0, 0.03, 0.14, 0.38, 1], [dx * k, dx * k, dx * k, 0, 0]) },
          { translateY: at([0, 0.03, 0.14, 0.38, 1], [dy * k, dy * k, dy * k, 0, 0]) },
        ],
      }}>
        <Star x={x} y={y} r={11 * k} color={color} style={{
          opacity: at([0, 0.03, 0.14, 0.32, 0.42, 1], [0, 0, 1, 1, 0, 0]),
          transform: [{ scale: at([0, 0.03, 0.14, 0.38, 1], [0, 0, 1.3, 1, 1]) }, { rotate: at([0, 0.38], ["0deg", "180deg"]) }],
        }} />
        <Animated.View style={{
          position: "absolute", left: x - 7.5 * k, top: y - 7.5 * k, width: 15 * k, height: 15 * k, borderRadius: 7.5 * k, backgroundColor: color,
          opacity: at([0, 0.32, 0.44, 1], [0, 0, 1, 1]), transform: [{ scale: at([0, 0.32, 0.44, 1], [0.3, 0.3, 1, 1]) }],
        }} />
      </Animated.View>
    );
  });

  const [ax, ay] = p(TREE.apex);
  const [tx, ty] = p([55, 79]);

  return (
    <View style={{ width: size, height: size }} accessible accessibilityRole="image" accessibilityLabel="TimberChat is loading">
      <Animated.View style={{ position: "absolute", left: 0, top: 0, width: size, height: size, opacity: fade }}>
        {lines}
        <Animated.View pointerEvents="none" style={{
          position: "absolute", left: tx, top: ty, width: 10 * k, height: 31 * k, borderRadius: 5 * k, backgroundColor: color,
          transformOrigin: "top", transform: [{ scaleY: at([0, 0.48, 0.6, 1], [0.001, 0.001, 1, 1]) }],
        }} />
        {nodes}
        <Star x={ax} y={ay} r={17 * k} color={color} style={{
          opacity: at([0, 0.22, 0.34, 1], [0, 0, 1, 1]),
          transform: [
            { translateY: at([0, 0.22, 0.34, 0.48, 1], [-40 * k, -40 * k, -40 * k, 0, 0]) },
            { scale: at([0, 0.22, 0.34, 0.48, 0.64, 0.72, 1], [0, 0, 1.4, 1, 1.18, 1, 1]) },
            { rotate: at([0, 0.64, 0.72, 1], ["0deg", "0deg", "90deg", "90deg"]) },
          ],
        }} />
      </Animated.View>
    </View>
  );
}
