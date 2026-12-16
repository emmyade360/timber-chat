// The sign-in sequence: night to dawn. Stars spark, six of them gather into the
// constellation tree, the branches draw, the top star flares; when the app is
// signed in (and never before the 12-second build is over) the sky turns to day.
//
// Everything moves with transforms and opacity only, so Android animates it on the
// UI thread and it stays smooth on mid-range phones.
import { useEffect, useMemo, useRef } from "react";
import { AccessibilityInfo, Animated, Easing, StyleSheet, View, useWindowDimensions } from "react-native";
import Svg, { Path } from "react-native-svg";
import Logo, { TREE, starPath } from "./Logo";
import { colors } from "./theme";

/** Every moment of the sequence is stretched by this much: slower is calmer. */
const PACE = 1.25;
export const BUILD_SECONDS = 12 * PACE;

const SKY = [[40, 80, 5], [120, 134, 4], [250, 150, 6], [365, 210, 4], [115, 330, 5], [28, 410, 4], [372, 450, 6], [140, 560, 4], [280, 720, 5], [64, 740, 4]];
const SKY_APPEAR = [0.1, 0.5, 0.8, 1.2, 1.4, 1.8, 2.0, 2.3, 2.5, 2.9];
const START = [[312, 196], [60, 170], [330, 330], [40, 520], [196, 548], [350, 590]];
const APPEAR = [2.2, 0.3, 1.0, 1.6, 0.6, 2.6];
const BURST = [[0, -70], [50, -50], [70, 0], [50, 50], [0, 70], [-50, 50], [-70, 0], [-50, -50]];

function Star({ x, y, r, color = "#FFFFFF", style }) {
  return (
    <Animated.View pointerEvents="none" style={[{ position: "absolute", left: x - r, top: y - r, width: r * 2, height: r * 2 }, style]}>
      <Svg width={r * 2} height={r * 2} viewBox={`${-r} ${-r} ${r * 2} ${r * 2}`}>
        <Path d={starPath(0, 0, r)} fill={color} />
      </Svg>
    </Animated.View>
  );
}

/**
 * Props: `ready` (signed in), `onDawn` (the day has fully arrived), `dim` (sign-in
 * failed: the stars fade back), `onBuilt` (the 12 s sequence has finished).
 */
export default function NightSky({ ready, dim, onBuilt, onDawn, children, dayChildren, instant = false }) {
  const { width: W, height: H } = useWindowDimensions();
  const t = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;
  const dawn = useRef(new Animated.Value(0)).current;
  const dimmed = useRef(new Animated.Value(1)).current;
  const built = useRef(false);
  const dawnStarted = useRef(false);
  const onBuiltRef = useRef(onBuilt);
  const onDawnRef = useRef(onDawn);
  onBuiltRef.current = onBuilt;
  onDawnRef.current = onDawn;

  // Layout: sky in screen proportions, the tree centred and scaled to the width.
  const geo = useMemo(() => {
    const sx = W / 390;
    const sy = H / 844;
    const k = 1.6 * Math.min(sx, sy * 1.1);
    const tx = (W - 120 * k) / 2;
    const ty = H * 0.3;
    const at = ([x, y]) => [tx + x * k, ty + y * k];
    return { sx, sy, k, tx, ty, at };
  }, [W, H]);

  useEffect(() => {
    let cancelled = false;
    const finish = () => {
      if (cancelled) return;
      built.current = true;
      onBuiltRef.current?.();
    };
    AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (cancelled) return;
      if (reduce) {
        t.setValue(BUILD_SECONDS);
        setTimeout(finish, BUILD_SECONDS * 1000);
      } else {
        Animated.timing(t, { toValue: BUILD_SECONDS, duration: BUILD_SECONDS * 1000, easing: Easing.linear, useNativeDriver: true }).start(finish);
      }
    });
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    const pulseTimer = setTimeout(() => loop.start(), BUILD_SECONDS * 1000);
    return () => {
      cancelled = true;
      clearTimeout(pulseTimer);
      loop.stop();
    };
  }, [t, pulse]);

  // Dawn: when signed in and the build is over.
  useEffect(() => {
    if (!ready || dawnStarted.current) return undefined;
    const start = () => {
      if (dawnStarted.current) return;
      dawnStarted.current = true;
      Animated.timing(dawn, { toValue: 1, duration: 900, easing: Easing.out(Easing.quad), useNativeDriver: true }).start(() => onDawnRef.current?.());
    };
    if (built.current || instant) {
      start();
      return undefined;
    }
    const id = t.addListener(({ value }) => {
      if (value >= BUILD_SECONDS) start();
    });
    const timer = setInterval(() => { if (built.current) start(); }, 250);
    return () => {
      t.removeListener(id);
      clearInterval(timer);
    };
  }, [ready, dawn, t, instant]);

  useEffect(() => {
    Animated.timing(dimmed, { toValue: dim ? 0.35 : 1, duration: 600, useNativeDriver: true }).start();
  }, [dim, dimmed]);

  // Keyframes are written in seconds of the original 12-second sequence.
  const at = (input, output) => t.interpolate({ inputRange: input.map((s) => s * PACE), outputRange: output, extrapolate: "clamp" });
  const { k, at: pos } = geo;
  const [apx, apy] = pos(TREE.apex);

  const sky = SKY.map(([x, y, r], i) => {
    const a = SKY_APPEAR[i];
    const settle = Math.max(a + 0.5, 3.3);
    return (
      <Star key={`s${i}`} x={x * geo.sx} y={y * geo.sy} r={r * Math.min(geo.sx, 1.2)}
        style={{ opacity: at([a, a + 0.4, settle, settle + 1.7], [0, 1, 1, 0.4]), transform: [{ scale: at([a, a + 0.4, a + 0.8], [0, 1.4, 1]) }] }} />
    );
  });

  const lines = TREE.lines.map(([a, b], i) => {
    const [x1, y1] = pos(a);
    const [x2, y2] = pos(b);
    const length = Math.hypot(x2 - x1, y2 - y1);
    const thick = 5 * k;
    const start = 6.2 + i * 0.06;
    return (
      <Animated.View key={`l${i}`} pointerEvents="none" style={{
        position: "absolute", left: x1, top: y1 - thick / 2, width: length, height: thick, borderRadius: thick / 2,
        backgroundColor: "#FFFFFF", transformOrigin: "left center",
        transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }, { scaleX: at([start, start + 2], [0.001, 1]) }],
      }} />
    );
  });

  const nodes = [TREE.apex, ...TREE.nodes].map((node, i) => {
    const [nx, ny] = pos(node);
    const [sx, sy] = [START[i][0] * geo.sx, START[i][1] * geo.sy];
    const a = APPEAR[i];
    const move = {
      opacity: at([a, a + 0.4], [0, 1]),
      transform: [
        { translateX: at([0, 3, 6], [sx - nx, sx - nx, 0]) },
        { translateY: at([0, 3, 6], [sy - ny, sy - ny, 0]) },
        { scale: at([a, a + 0.4, a + 0.8], [0, 1.5, 1]) },
      ],
    };
    if (i === 0) {
      return (
        <Animated.View key="apex" pointerEvents="none" style={[StyleSheet.absoluteFill, move]}>
          <Star x={nx} y={ny} r={17 * k} style={{
            transform: [
              { scale: at([9, 9.5, 10.4], [1, 1.9, 1]) },
              { scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.18] }) },
              { rotate: at([9, 10.4], ["0deg", "90deg"]) },
            ],
          }} />
        </Animated.View>
      );
    }
    return (
      <Animated.View key={`n${i}`} pointerEvents="none" style={[StyleSheet.absoluteFill, move]}>
        <Star x={nx} y={ny} r={11 * k} style={{ opacity: at([5.6, 6.3], [1, 0]), transform: [{ rotate: at([0, 5.6], ["0deg", "180deg"]) }] }} />
        <Animated.View style={{
          position: "absolute", left: nx - 7.5 * k, top: ny - 7.5 * k, width: 15 * k, height: 15 * k, borderRadius: 7.5 * k, backgroundColor: "#FFFFFF",
          opacity: at([5.8, 6.5], [0, 1]), transform: [{ scale: at([5.8, 6.5], [0.3, 1]) }],
        }} />
      </Animated.View>
    );
  });

  const [mx, my] = pos([55, 79]);
  const trunk = (
    <Animated.View pointerEvents="none" style={{
      position: "absolute", left: mx, top: my, width: 10 * k, height: 31 * k, borderRadius: 5 * k, backgroundColor: "#FFFFFF",
      transformOrigin: "top", transform: [{ scaleY: at([7.6, 8.8], [0.001, 1]) }],
    }} />
  );

  const rings = [0, 0.5].map((delay) => (
    <Animated.View key={`r${delay}`} pointerEvents="none" style={{
      position: "absolute", left: apx - 10 * k, top: apy - 10 * k, width: 20 * k, height: 20 * k, borderRadius: 10 * k,
      borderWidth: 1.6, borderColor: "#FFFFFF",
      opacity: at([9 + delay, 9.2 + delay, 10.8 + delay], [0, 0.9, 0]),
      transform: [{ scale: at([9 + delay, 9.2 + delay, 10.8 + delay], [0.2, 0.4, 7]) }],
    }} />
  ));

  const burst = BURST.map(([bx, by], i) => (
    <Star key={`b${i}`} x={apx} y={apy} r={6 * k / 1.6} style={{
      opacity: at([9.3, 9.6, 11], [0, 1, 0]),
      transform: [
        { translateX: at([9.3, 11], [0, bx * k / 1.6]) },
        { translateY: at([9.3, 11], [0, by * k / 1.6]) },
        { scale: at([9.3, 9.6, 11], [0, 1, 0.3]) },
      ],
    }} />
  ));

  return (
    <View style={StyleSheet.absoluteFill}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.night }]} accessible accessibilityRole="image"
        accessibilityLabel="Stars gather into the TimbaChat tree">
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: dimmed }]}>
          {sky}
          {rings}
          {lines}
          {trunk}
          {nodes}
          {burst}
        </Animated.View>
      </View>
      {children}
      <Animated.View pointerEvents={ready ? "auto" : "none"} style={[StyleSheet.absoluteFill, { backgroundColor: colors.ground, opacity: dawn }]}>
        <View style={{ position: "absolute", left: geo.tx, top: geo.ty - 2.5 * k }}>
          <Logo size={120 * k} color={colors.accent} label="TimbaChat" />
        </View>
        {dayChildren}
      </Animated.View>
    </View>
  );
}
