// Explore: people nearby who turned it on, one card at a time. Swipe right (or
// Connect) sends a contact request; swipe left (or Pass) skips them for a week.
// Opt-in, 18+ only, and only a ~1 km area ever leaves the phone.
import * as Location from "expo-location";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Animated, PanResponder, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { useApp } from "../app/AppContext";
import { ApiError } from "../core/api.js";
import { useMe } from "../services/me";
import { askLocation } from "../services/permissions";
import { Avatar, Button, PermissionCard, Screen, T } from "../ui/components";
import Icon from "../ui/Icon";
import { colors } from "../ui/theme";

const RADII = [5, 10, 20, 50];
const PASS_KEY = "explore_passed";
const PASS_FOR_MS = 7 * 24 * 3600 * 1000;
const SPOT_EVERY_MS = 15 * 60 * 1000;
const SWIPE_AT = 110;
let lastSpotAt = 0;

function passed(repo) {
  try {
    const all = JSON.parse(repo.getValue(PASS_KEY) || "{}");
    const now = Date.now();
    return Object.fromEntries(Object.entries(all).filter(([, at]) => now - at < PASS_FOR_MS));
  } catch {
    return {};
  }
}

function rememberPass(repo, id) {
  const entries = Object.entries({ ...passed(repo), [id]: Date.now() }).sort((a, b) => b[1] - a[1]).slice(0, 500);
  repo.setValue(PASS_KEY, JSON.stringify(Object.fromEntries(entries)));
}

const LOCATION_TIMEOUT_MS = 15000;

class NoFix extends Error {}

/** The rough area, or NoFix when the phone can't place itself in time (location off, indoors). */
async function currentSpot() {
  const recent = await Location.getLastKnownPositionAsync({ maxAge: 30 * 60 * 1000 }).catch(() => null);
  let timer;
  const position = recent || await Promise.race([
    Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low }).catch(() => { throw new NoFix(); }),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new NoFix()), LOCATION_TIMEOUT_MS); }),
  ]).finally(() => clearTimeout(timer));
  return { lat: position.coords.latitude, lon: position.coords.longitude };
}

function Intro({ onDone, services }) {
  const [adult, setAdult] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null); // "location" | "network"

  const turnOn = async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (!(await askLocation())) {
        setProblem("location");
        return;
      }
      const spot = await currentSpot();
      await services.session.authed("/api/explore", { method: "PUT", body: { ...spot, adult: true } });
      lastSpotAt = Date.now();
      onDone();
    } catch (error) {
      setProblem(error instanceof NoFix ? "fix" : "network");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.intro}>
      <View style={styles.introMark}><Icon name="compass" size={40} color={colors.accent} strokeWidth={1.7} /></View>
      <T weight="heavy" style={styles.introTitle}>Meet people nearby</T>
      <T style={styles.introText}>{"See people around you who turned Explore on, and send a contact request to the ones you'd like to talk to."}</T>
      <View style={styles.points}>
        {[
          ["pin", "Only your rough area (about 1 km) is used, never your exact spot."],
          ["userPlus", "Swipe right to send a request. They choose whether to accept."],
          ["eye", "Turn it off any time in Profile > Privacy."],
        ].map(([icon, text]) => (
          <View key={icon} style={styles.point}>
            <Icon name={icon} size={18} color={colors.accent} />
            <T style={{ flex: 1, fontSize: 14, lineHeight: 20 }}>{text}</T>
          </View>
        ))}
      </View>
      <Pressable onPress={() => setAdult(!adult)} style={styles.check} accessibilityRole="checkbox" accessibilityState={{ checked: adult }}>
        <View style={[styles.box, adult && styles.boxOn]}>{adult ? <Icon name="check" size={16} color="#FFFFFF" strokeWidth={2.6} /> : null}</View>
        <T weight="semibold" style={{ fontSize: 15 }}>{"I'm 18 or older"}</T>
      </Pressable>
      {problem === "location" ? (
        <PermissionCard icon="pin" title="Location is off" body="Explore needs your approximate location" onPress={turnOn} onClose={() => setProblem(null)} />
      ) : null}
      {problem === "fix" ? <T style={{ color: colors.danger, textAlign: "center" }}>{"Couldn't find your area. Make sure location is on, then try again."}</T> : null}
      {problem === "network" ? <T style={{ color: colors.danger, textAlign: "center" }}>{"Couldn't turn Explore on. Check your connection and try again."}</T> : null}
      <Button label="Turn on Explore" onPress={turnOn} busy={busy} disabled={!adult} />
    </ScrollView>
  );
}

function PersonCard({ person }) {
  return (
    <View style={styles.cardInner}>
      <Avatar name={person.username} size={112} />
      <T weight="heavy" style={styles.name} numberOfLines={1}>@{person.username}</T>
      <View style={styles.distance}>
        <Icon name="pin" size={14} color={colors.accent} />
        <T weight="semibold" style={{ fontSize: 13, color: colors.accent }}>{person.distance_km <= 1 ? "Under 1 km away" : `About ${person.distance_km} km away`}</T>
      </View>
      <T style={[styles.bio, !person.bio && { color: colors.faint }]} numberOfLines={5}>{person.bio || "No bio yet."}</T>
    </View>
  );
}

function Deck({ people, onSwipe }) {
  const { width } = useWindowDimensions();
  const [pan] = useState(() => new Animated.ValueXY());
  const top = people[0];
  const fling = useCallback((direction) => {
    Animated.timing(pan, { toValue: { x: direction * width * 1.3, y: 0 }, duration: 220, useNativeDriver: false }).start(() => {
      pan.setValue({ x: 0, y: 0 });
      onSwipe(direction > 0 ? "connect" : "pass");
    });
  }, [pan, width, onSwipe]);
  const responder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderMove: Animated.event([null, { dx: pan.x, dy: pan.y }], { useNativeDriver: false }),
    onPanResponderRelease: (_, g) => {
      if (g.dx > SWIPE_AT) fling(1);
      else if (g.dx < -SWIPE_AT) fling(-1);
      else Animated.spring(pan, { toValue: { x: 0, y: 0 }, friction: 6, useNativeDriver: false }).start();
    },
  }), [pan, fling]);

  if (!top) return null;
  const rotate = pan.x.interpolate({ inputRange: [-width, 0, width], outputRange: ["-12deg", "0deg", "12deg"] });
  const connectOpacity = pan.x.interpolate({ inputRange: [0, SWIPE_AT], outputRange: [0, 1], extrapolate: "clamp" });
  const passOpacity = pan.x.interpolate({ inputRange: [-SWIPE_AT, 0], outputRange: [1, 0], extrapolate: "clamp" });

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.deck}>
        {people[1] ? <View style={[styles.card, styles.behind]}><PersonCard person={people[1]} /></View> : null}
        <Animated.View {...responder.panHandlers} accessible accessibilityLabel={`${top.username}, about ${top.distance_km} kilometres away. ${top.bio}`}
          accessibilityActions={[{ name: "connect", label: "Send request" }, { name: "pass", label: "Pass" }]}
          onAccessibilityAction={(event) => fling(event.nativeEvent.actionName === "connect" ? 1 : -1)}
          style={[styles.card, { transform: [{ translateX: pan.x }, { translateY: pan.y }, { rotate }] }]}>
          <PersonCard person={top} />
          <Animated.View style={[styles.stamp, styles.stampConnect, { opacity: connectOpacity }]}><T weight="heavy" style={{ color: colors.online, fontSize: 18 }}>CONNECT</T></Animated.View>
          <Animated.View style={[styles.stamp, styles.stampPass, { opacity: passOpacity }]}><T weight="heavy" style={{ color: colors.danger, fontSize: 18 }}>PASS</T></Animated.View>
        </Animated.View>
      </View>
      <View style={styles.actions}>
        <Pressable onPress={() => fling(-1)} accessibilityRole="button" accessibilityLabel="Pass" style={({ pressed }) => [styles.round, styles.passButton, pressed && { opacity: 0.8 }]}>
          <Icon name="close" size={28} color={colors.danger} strokeWidth={2.4} />
        </Pressable>
        <Pressable onPress={() => fling(1)} accessibilityRole="button" accessibilityLabel="Send contact request" style={({ pressed }) => [styles.round, styles.connectButton, pressed && { opacity: 0.85 }]}>
          <Icon name="userPlus" size={30} color="#FFFFFF" strokeWidth={2.2} />
        </Pressable>
      </View>
    </View>
  );
}

export default function ExploreScreen() {
  const { services } = useApp();
  const { me, patch } = useMe(services);
  const [radius, setRadius] = useState(10);
  const [people, setPeople] = useState(null);
  const [state, setState] = useState("idle"); // idle | error
  // The distance the cards on screen were found with; null while loading.
  const [radiusShown, setRadiusShown] = useState(null);
  const reload = (km = radius) => {
    setState("idle");
    setRadiusShown(null);
    setRadius(km);
    load(km);
  };
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  const say = (text) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2600);
  };
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const load = useCallback(async (km) => {
    if (!services) return;
    try {
      // Keep the spot current without asking for location on every visit.
      if (Date.now() - lastSpotAt > SPOT_EVERY_MS && (await Location.getForegroundPermissionsAsync()).granted) {
        const spot = await currentSpot().catch(() => null);
        if (spot) {
          await services.session.authed("/api/explore", { method: "PUT", body: { ...spot, adult: true } }).catch(() => {});
          lastSpotAt = Date.now();
        }
      }
      const result = await services.session.authed(`/api/explore?radius_km=${km}`);
      const skip = passed(services.repo);
      setPeople(result.people.filter((person) => !skip[person.id]));
      setRadiusShown(km);
      setState("idle");
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        patch({ explore: false });
        setState("idle");
      } else {
        setState("error");
      }
    }
  }, [services, patch]);

  // First visit, or Explore just turned on: the load's results arrive asynchronously.
  useEffect(() => {
    if (me?.explore) load(radius);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me?.explore, load]);

  const onSwipe = (action) => {
    const [person, ...rest] = people;
    setPeople(rest);
    if (action === "pass") {
      rememberPass(services.repo, person.id);
      return;
    }
    services.client.requestContact(person.id)
      .then(() => say(`Request sent to @${person.username}`))
      .catch((error) => say(error?.message && error.status ? error.message : "Couldn't send the request. Try again later."));
  };

  if (!me) {
    return <Screen edges={["top"]}><View style={styles.center}><ActivityIndicator color={colors.accent} /></View></Screen>;
  }
  if (!me.explore) {
    return <Screen edges={["top"]}><Intro services={services} onDone={() => patch({ explore: true })} /></Screen>;
  }

  return (
    <Screen edges={["top"]}>
      <View style={styles.top}>
        <T weight="heavy" style={styles.title} accessibilityRole="header">Explore</T>
        <View style={styles.radii} accessibilityRole="radiogroup">
          {RADII.map((km) => (
            <Pressable key={km} onPress={() => { if (km !== radius) reload(km); }} accessibilityRole="radio" accessibilityState={{ selected: km === radius }}
              style={[styles.radius, km === radius && styles.radiusOn]}>
              <T weight="bold" style={{ fontSize: 13, color: km === radius ? colors.onAccent : colors.ink }}>{km} km</T>
            </Pressable>
          ))}
        </View>
      </View>

      {state !== "error" && radiusShown === null ? <View style={styles.center}><ActivityIndicator color={colors.accent} /></View> : null}
      {state === "error" ? (
        <View style={styles.center}>
          <T weight="bold" style={{ fontSize: 17 }}>{"Couldn't load people nearby"}</T>
          <Button label="Try again" small onPress={() => reload()} />
        </View>
      ) : null}
      {state === "idle" && radiusShown !== null && people && !people.length ? (
        <View style={styles.center}>
          <View style={styles.introMark}><Icon name="compass" size={34} color={colors.accent} strokeWidth={1.7} /></View>
          <T weight="bold" style={{ fontSize: 18 }}>No one new nearby</T>
          <T style={{ color: colors.muted, textAlign: "center", lineHeight: 21 }}>Try a wider distance, or check back later as more people join.</T>
          <View style={{ flexDirection: "row", gap: 10 }}>
            {radius < 50 ? <Button label={`Widen to ${RADII[RADII.indexOf(radius) + 1]} km`} small onPress={() => reload(RADII[RADII.indexOf(radius) + 1])} /> : null}
            <Button label="Refresh" small variant="secondary" onPress={() => reload()} />
          </View>
        </View>
      ) : null}
      {radiusShown !== null && people?.length ? <Deck people={people} onSwipe={onSwipe} /> : null}

      {toast ? <View style={styles.toast} accessibilityLiveRegion="polite"><T weight="semibold" style={{ color: "#FFFFFF", fontSize: 14 }}>{toast}</T></View> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 6, gap: 12 },
  title: { fontSize: 32, letterSpacing: -0.8 },
  radii: { flexDirection: "row", gap: 8 },
  radius: { height: 36, paddingHorizontal: 14, borderRadius: 18, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  radiusOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 32 },
  deck: { flex: 1, marginHorizontal: 20, marginTop: 8 },
  card: { ...StyleSheet.absoluteFill, borderRadius: 28, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, overflow: "hidden" },
  behind: { transform: [{ scale: 0.95 }, { translateY: 14 }], opacity: 0.7 },
  cardInner: { flex: 1, alignItems: "center", justifyContent: "center", padding: 28, gap: 12 },
  name: { fontSize: 26, marginTop: 8 },
  distance: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: colors.accentSoft },
  bio: { fontSize: 16, lineHeight: 23, textAlign: "center", color: colors.ink, marginTop: 6 },
  stamp: { position: "absolute", top: 24, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10, borderWidth: 2.5, backgroundColor: colors.surface },
  stampConnect: { left: 24, borderColor: colors.online, transform: [{ rotate: "-10deg" }] },
  stampPass: { right: 24, borderColor: colors.danger, transform: [{ rotate: "10deg" }] },
  actions: { flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 36, paddingVertical: 18 },
  round: { alignItems: "center", justifyContent: "center" },
  passButton: { width: 64, height: 64, borderRadius: 32, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  connectButton: { width: 74, height: 74, borderRadius: 37, backgroundColor: colors.accent },
  intro: { padding: 24, paddingTop: 40, gap: 18, alignItems: "stretch" },
  introMark: { width: 80, height: 80, borderRadius: 40, backgroundColor: colors.accentSoft, alignItems: "center", justifyContent: "center", alignSelf: "center" },
  introTitle: { fontSize: 28, textAlign: "center", letterSpacing: -0.6 },
  introText: { fontSize: 15, lineHeight: 22, color: colors.muted, textAlign: "center" },
  points: { gap: 14, padding: 16, borderRadius: 20, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  point: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  check: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 6, minHeight: 44 },
  box: { width: 26, height: 26, borderRadius: 8, borderWidth: 2, borderColor: colors.line, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface },
  boxOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  toast: { position: "absolute", bottom: 16, alignSelf: "center", backgroundColor: colors.ink, paddingHorizontal: 18, paddingVertical: 12, borderRadius: 999 },
});
