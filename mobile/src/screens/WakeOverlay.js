// Shown when the app comes back and the free server has gone to sleep: the night
// sky returns with "Connecting, please wait" instead of chats that look stuck,
// and turns to day the moment the live connection is back.
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { wakeServer } from "../core/wake.js";
import { Button, T } from "../ui/components";
import ConnectingLine from "../ui/ConnectingLine";
import NightSky from "../ui/NightSky";
import { colors } from "../ui/theme";

/** Is the phone online at all? Android's own tiny connectivity check (no body). */
export async function hasInternet(timeout = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch("https://connectivitycheck.gstatic.com/generate_204", { signal: controller.signal });
    return response.status === 204;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export default function WakeOverlay({ api, client, onClose }) {
  const [ready, setReady] = useState(client.status === "online");
  const [failed, setFailed] = useState(false);
  const [run, setRun] = useState(0);

  // Wake the server, then reconnect at once instead of waiting out the backoff.
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    wakeServer(api, { signal: controller.signal }).then((up) => {
      if (controller.signal.aborted) return;
      if (up) client.wake();
      else setFailed(true);
    });
    return () => controller.abort();
  }, [api, client, run]);

  useEffect(() => client.subscribe((type, status) => {
    if (type === "status" && status === "online") setReady(true);
  }), [client]);

  return (
    <View style={StyleSheet.absoluteFill}>
      <NightSky key={run} ready={ready} dim={failed} instant onDawn={onClose}
        dayChildren={
          <SafeAreaView style={styles.overlay} pointerEvents="none">
            <View style={{ flex: 1 }} />
            <View style={styles.message}>
              <T weight="heavy" style={styles.title}>Connected</T>
              <T style={[styles.body, { color: colors.muted }]}>Back to your chats</T>
            </View>
          </SafeAreaView>
        }>
        <SafeAreaView style={styles.overlay} pointerEvents="box-none">
          <View style={{ flex: 1 }} />
          {failed ? (
            <View style={{ gap: 14 }}>
              <T weight="heavy" style={[styles.title, { color: "#FFFFFF", textAlign: "left" }]}>The server is still asleep</T>
              <T style={[styles.body, { color: colors.nightSoft, textAlign: "left" }]}>
                It didn't wake up this time. Your chats are safe on this phone, and messages you write will send once it's back.
              </T>
              <Button label="Try again" variant="light" onPress={() => setRun((n) => n + 1)} style={{ marginTop: 10 }} />
              <Button label="Read chats offline" variant="outline" onPress={onClose} />
            </View>
          ) : (
            <View style={{ gap: 18 }}>
              <View style={styles.message} accessibilityLiveRegion="polite">
                <T weight="heavy" style={[styles.title, { color: "#FFFFFF" }]}>Reconnecting</T>
                <T style={[styles.body, { color: colors.nightSoft }]}>TimbaChat's server is waking up. Your chats are safe on this phone.</T>
              </View>
              <ConnectingLine />
              <Button label="Read chats while you wait" variant="outline" onPress={onClose} />
            </View>
          )}
        </SafeAreaView>
      </NightSky>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, paddingHorizontal: 28, paddingTop: 20, paddingBottom: 56 },
  message: { alignItems: "center", gap: 6 },
  title: { fontSize: 24, textAlign: "center" },
  body: { fontSize: 15, lineHeight: 22, textAlign: "center" },
});
