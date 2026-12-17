// The loading screen: the constellation tree forms while the app signs in and
// opens its live connection. It stays up until the chats are truly ready, with
// nothing but a small "Connecting…": no talk of servers or waiting.
import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useApp } from "../app/AppContext";
import { wakeServer } from "../core/wake.js";
import { askForNotificationsOnce, createChannels, registerDevice } from "../services/push";
import { Button, MotionView, Screen, T } from "../ui/components";
import Logo from "../ui/Logo";
import TreeLoader from "../ui/TreeLoader";
import { colors } from "../ui/theme";

/** Long enough that a fast network doesn't make the screen flash. */
const MIN_SHOW_MS = 900;
/** After signing in, how long to wait for the live connection before opening anyway. */
const SOCKET_WAIT_MS = 25000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves once the chat client is connected, or after `ms`. */
function connected(client, ms) {
  if (client.status === "online") return Promise.resolve(true);
  return new Promise((resolve) => {
    let stop = () => {};
    const timer = setTimeout(() => { stop(); resolve(false); }, ms);
    stop = client.subscribe((type, status) => {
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
  const [failed, setFailed] = useState(false);
  const [run, setRun] = useState(0);

  useEffect(() => {
    if (!services) return undefined;
    const controller = new AbortController();
    const aborted = () => controller.signal.aborted;
    const shownAt = Date.now();

    const signIn = async () => {
      if (signin?.mode !== "register") return services.session.login();
      try {
        return await services.session.register(signin.username);
      } catch (error) {
        // A reply lost while the server woke: the retry finds the account already
        // made. If these keys can sign in, it was ours all along.
        if (error.status === 409) {
          const mine = await services.session.login().catch(() => null);
          if (mine) return mine;
        }
        throw error;
      }
    };

    const refuse = (error) => {
      if (error.status === 409 && signin?.mode === "register") return actions.signInRefused("taken", error.message);
      if (error.status === 404) return actions.signInRefused("no-account", "No TimberChat account uses those words. Check them and try again.");
      setFailed(true);
    };

    (async () => {
      let result;
      try {
        // Fast path: an awake server answers straight away.
        result = await signIn();
      } catch (error) {
        if (aborted()) return;
        if (error.status !== 0) return refuse(error);
        // Asleep or unreachable: keep trying, gently, until it answers.
        if (!(await wakeServer(services.api, { signal: controller.signal }))) {
          if (!aborted()) setFailed(true);
          return;
        }
        if (aborted()) return;
        try {
          result = await signIn();
        } catch (again) {
          if (!aborted()) refuse(again);
          return;
        }
      }
      if (aborted()) return;

      services.client.start();
      createChannels().catch(() => {});
      if (signin?.mode !== "login") await askForNotificationsOnce().catch(() => false);
      registerDevice(services.session).catch(() => {});
      await connected(services.client, SOCKET_WAIT_MS);
      const rest = MIN_SHOW_MS - (Date.now() - shownAt);
      if (rest > 0) await sleep(rest);
      if (!aborted()) await actions.signedIn(result.username);
    })();
    return () => controller.abort();
  }, [services, signin, actions, run]);

  return (
    <Screen>
      <MotionView>
        <View style={styles.status} accessibilityLiveRegion="polite">
          {!failed ? <ActivityIndicator size="small" color={colors.accent} /> : null}
          <T weight="medium" style={styles.caption}>{failed ? "Couldn't connect" : "Connecting…"}</T>
        </View>
        <View style={styles.center}>
          {failed ? <Logo size={88} background={colors.accentSoft} /> : <TreeLoader size={112} />}
          <T weight="heavy" style={styles.title}>TimberChat</T>
          <T style={styles.caption}>A little closer to your people.</T>
        </View>
        {failed ? (
          <View style={styles.footer}>
            <T style={styles.explanation}>Check your connection and try again.{account?.registered ? " Your saved chats are available offline." : " Your account details are safe on this phone."}</T>
            <Button label="Try again" onPress={() => { setFailed(false); setRun((n) => n + 1); }} />
            {account?.registered ? <Button label="Open saved chats" variant="secondary" onPress={actions.readOffline} /> : null}
            {signin?.mode !== "login" ? <Button label="Back" variant="ghost" onPress={actions.showWelcome} /> : null}
          </View>
        ) : null}
      </MotionView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  status: { flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 8, padding: 20 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16, padding: 24 },
  title: { fontSize: 30, letterSpacing: -0.8 },
  caption: { fontSize: 13, color: colors.muted },
  footer: { padding: 24, gap: 12 },
  explanation: { fontSize: 14, lineHeight: 22, color: colors.muted, textAlign: "center", marginBottom: 8 },
});
