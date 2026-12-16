// Waking the free server and signing in, behind the night-to-dawn sequence.
// It never finishes in under 15 seconds, by design, and dawn only breaks once
// the live connection is open, so the chats never appear still waiting.
import { useEffect, useRef, useState } from "react";
import { Animated, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useApp } from "../app/AppContext";
import { wakeServer, WAKE_DELAYS } from "../core/wake.js";
import { createChannels, registerDevice } from "../services/push";
import { Button, T } from "../ui/components";
import ConnectingLine from "../ui/ConnectingLine";
import NightSky, { BUILD_SECONDS } from "../ui/NightSky";
import { colors } from "../ui/theme";

const STEP = BUILD_SECONDS / 4;
const STAGES = [
  { at: 0, title: "Waking up TimbaChat", body: "Our free server naps when it's quiet." },
  { at: STEP, title: "Finding your stars", body: "The server is answering." },
  { at: STEP * 2, title: "Growing your tree", body: "Checking your keys on this phone." },
  { at: STEP * 3, title: "Almost there", body: "Opening your private line." },
];
/** How long sign-in waits for the live connection before opening the chats anyway. */
const SOCKET_WAIT_MS = 20000;

/** Resolves once the chat client is connected, or after `ms`. */
function connected(client, ms) {
  if (client.status === "online") return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => { stop(); resolve(false); }, ms);
    const stop = client.subscribe((type, status) => {
      if (type === "status" && status === "online") {
        clearTimeout(timer);
        stop();
        resolve(true);
      }
    });
  });
}

export default function SignInScreen() {
  const { services, signin, account, actions } = useApp();
  const [stage, setStage] = useState(0);
  const [built, setBuilt] = useState(false);
  const [awake, setAwake] = useState(false);
  const [attempt, setAttempt] = useState(1);
  const [ready, setReady] = useState(null); // the username, once signed in
  const [failed, setFailed] = useState(false);
  const [run, setRun] = useState(0);
  const fade = useRef(new Animated.Value(1)).current;

  // The stage line changes every three seconds, with a short fade.
  useEffect(() => {
    const timers = STAGES.slice(1).map((s, i) =>
      setTimeout(() => {
        Animated.timing(fade, { toValue: 0, duration: 250, useNativeDriver: true }).start(() => {
          setStage(i + 1);
          Animated.timing(fade, { toValue: 1, duration: 300, useNativeDriver: true }).start();
        });
      }, s.at * 1000),
    );
    return () => timers.forEach(clearTimeout);
  }, [fade, run]);

  // Wake, then sign in or register, then connect.
  useEffect(() => {
    if (!services) return undefined;
    const controller = new AbortController();
    (async () => {
      const up = await wakeServer(services.api, { onAttempt: setAttempt, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!up) {
        setFailed(true);
        return;
      }
      setAwake(true);
      let username;
      try {
        if (signin?.mode === "register") username = (await services.session.register(signin.username)).username;
        else username = (await services.session.login()).username;
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error.status === 409 && signin?.mode === "register") return actions.signInRefused("taken", error.message);
        if (error.status === 404) return actions.signInRefused("no-account", "No TimbaChat account uses those words. Check them and try again.");
        setFailed(true);
        return;
      }
      if (controller.signal.aborted) return;
      createChannels().catch(() => {});
      registerDevice(services.session).catch(() => {});
      services.client.start();
      await connected(services.client, SOCKET_WAIT_MS);
      if (controller.signal.aborted) return;
      setReady(username);
    })();
    return () => controller.abort();
  }, [services, signin, actions, run]);

  const retry = () => {
    setFailed(false);
    setAwake(false);
    setAttempt(1);
    setStage(0);
    setBuilt(false);
    setRun((n) => n + 1);
  };

  const waiting = built && !ready && !failed;
  const line = waiting
    ? { title: "Still waking up", body: `Free servers can take a minute. Try ${attempt} of ${WAKE_DELAYS.length}.` }
    : STAGES[stage];

  return (
    <View style={{ flex: 1, backgroundColor: colors.night }}>
      <NightSky
        key={run}
        ready={!!ready}
        dim={failed}
        onBuilt={() => setBuilt(true)}
        onDawn={() => actions.signedIn(ready)}
        dayChildren={
          <SafeAreaView style={styles.overlay} pointerEvents="none">
            <View style={[styles.pill, { borderColor: colors.line }]}>
              <View style={[styles.dot, { backgroundColor: colors.online }]} />
              <T weight="semibold" style={{ color: colors.muted, fontSize: 13 }}>Connected</T>
            </View>
            <View style={{ flex: 1 }} />
            <View style={styles.message}>
              <T weight="heavy" style={styles.title}>You're in</T>
              <T style={[styles.body, { color: colors.muted }]}>Welcome back, {ready || account?.username || ""}</T>
            </View>
          </SafeAreaView>
        }
      >
        <SafeAreaView style={styles.overlay} pointerEvents="box-none">
          {!failed ? (
            <View style={[styles.pill, { borderColor: colors.nightDim }]} accessibilityLiveRegion="polite">
              <View style={[styles.dot, { backgroundColor: awake ? colors.online : "#F2C14E" }]} />
              <T weight="semibold" style={{ color: colors.nightSoft, fontSize: 13 }}>{awake ? "Server awake" : "Server waking up"}</T>
            </View>
          ) : null}
          <View style={{ flex: 1 }} />
          {failed ? (
            <View style={styles.failure}>
              <T weight="heavy" style={[styles.title, { color: "#FFFFFF", textAlign: "left" }]}>The server is still asleep</T>
              <T style={[styles.body, { color: colors.nightSoft, textAlign: "left" }]}>
                TimbaChat runs on a free server that naps when nobody is chatting, and it didn't wake up this time.
                {account?.registered ? " Your chats are safe on this phone." : ""}
              </T>
              <Button label="Try again" variant="light" onPress={retry} style={{ marginTop: 10 }} />
              {account?.registered ? <Button label="Read chats offline" variant="outline" onPress={actions.readOffline} /> : null}
              {signin?.mode !== "login" ? <Button label="Back" variant="outline" onPress={actions.showWelcome} /> : null}
              <T style={{ color: colors.nightSoft, fontSize: 13, textAlign: "center" }}>Tried {WAKE_DELAYS.length} times over about 90 seconds</T>
            </View>
          ) : (
            <View style={{ gap: 18 }}>
              <Animated.View style={[styles.message, { opacity: fade }]} accessibilityLiveRegion="polite">
                <T weight="heavy" style={[styles.title, { color: "#FFFFFF" }]}>{line.title}</T>
                <T style={[styles.body, { color: colors.nightSoft }]}>{line.body}</T>
              </Animated.View>
              <ConnectingLine />
            </View>
          )}
        </SafeAreaView>
      </NightSky>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, paddingHorizontal: 28, paddingTop: 20, paddingBottom: 56 },
  pill: { alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, borderWidth: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  message: { alignItems: "center", gap: 6, minHeight: 90 },
  title: { fontSize: 24, textAlign: "center" },
  body: { fontSize: 15, lineHeight: 22, textAlign: "center" },
  failure: { gap: 14 },
});
