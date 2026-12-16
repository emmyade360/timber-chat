import Constants from "expo-constants";
import { useEffect, useState } from "react";
import { Alert, AppState, Linking, ScrollView, StyleSheet, View } from "react-native";
import { incomingCall } from "../../modules/incoming-call";
import { useApp } from "../app/AppContext";
import { askForNotifications, notificationsAllowed, registerDevice } from "../services/push";
import { Avatar, Button, Card, Row, Screen, SectionLabel, T, Toggle } from "../ui/components";
import Icon from "../ui/Icon";
import { colors } from "../ui/theme";

export default function SettingsScreen({ onPhrase }) {
  const { account, services, actions } = useApp();
  const [hideLastSeen, setHideLastSeen] = useState(null);
  const [alerts, setAlerts] = useState(null);
  const [fullScreen, setFullScreen] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    services?.session.authed("/api/me").then((me) => setHideLastSeen(me.hide_last_seen)).catch(() => {});
    const refresh = () => {
      notificationsAllowed().then(setAlerts).catch(() => {});
      setFullScreen(incomingCall.canUseFullScreenIntent());
    };
    refresh();
    // Permissions change in system settings while the app is in the background.
    const sub = AppState.addEventListener("change", (state) => { if (state === "active") refresh(); });
    return () => sub.remove();
  }, [services]);

  const toggleLastSeen = async (show) => {
    const previous = hideLastSeen;
    setHideLastSeen(!show);
    try {
      await services.session.authed("/api/me/privacy", { method: "PATCH", body: { hide_last_seen: !show } });
    } catch {
      setHideLastSeen(previous);
      Alert.alert("Couldn't save that", "Check your connection and try again.");
    }
  };

  const turnOnAlerts = async () => {
    if (await askForNotifications()) {
      setAlerts(true);
      registerDevice(services.session).catch(() => {});
    } else {
      Linking.openSettings();
    }
  };

  const signOut = () => Alert.alert(
    "Sign out of TimbaChat?",
    account?.backedUp
      ? "Your chats are deleted from this phone. You can sign back in with your 12-word recovery phrase."
      : "You haven't saved your recovery phrase. Signing out deletes your account from this phone and you won't be able to get it back.",
    [{ text: "Cancel", style: "cancel" }, { text: "Sign out", style: "destructive", onPress: () => actions.signOut() }],
  );

  const remove = () => Alert.alert(
    "Delete your account?",
    "Your username is freed, your contacts lose you, and your chats are deleted from this phone. This can't be undone.",
    [{ text: "Cancel", style: "cancel" }, {
      text: "Delete", style: "destructive", onPress: async () => {
        setBusy(true);
        try {
          await actions.deleteAccount();
        } catch {
          setBusy(false);
          Alert.alert("Couldn't delete your account", "TimbaChat needs a connection for this. Try again when you're online.");
        }
      },
    }],
  );

  return (
    <Screen edges={["top"]}>
      <ScrollView contentContainerStyle={styles.body}>
        <T weight="heavy" style={styles.title} accessibilityRole="header">Settings</T>
        <View style={styles.profile}>
          <Avatar name={account?.username || "?"} size={64} />
          <View>
            <T weight="bold" style={{ fontSize: 20 }}>{account?.username}</T>
            <T style={{ fontSize: 14, color: colors.muted }}>Your username</T>
          </View>
        </View>

        {!account?.backedUp ? (
          <View style={styles.backup}>
            <View style={{ flexDirection: "row", gap: 10, alignItems: "center" }}>
              <Icon name="key" />
              <T weight="bold" style={{ fontSize: 16 }}>Back up your recovery phrase</T>
            </View>
            <T style={{ fontSize: 14, lineHeight: 21 }}>If you lose this phone, these 12 words are the only way back into your account and contacts.</T>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <Button label="Back up now" small onPress={onPhrase} />
            </View>
          </View>
        ) : null}

        <View>
          <SectionLabel>Privacy</SectionLabel>
          <Card>
            <Row first title="Show last seen" subtitle="Contacts see when you were last online"
              right={<Toggle label="Show last seen" value={hideLastSeen === null ? true : !hideLastSeen} onValueChange={toggleLastSeen} />} />
          </Card>
        </View>

        <View>
          <SectionLabel>Notifications</SectionLabel>
          <Card>
            <Row first title="Message alerts" subtitle={alerts ? "\"New message from …\", never the text" : "Off: you only see messages with the app open"}
              right={alerts ? <T weight="semibold" style={{ color: colors.online }}>On</T> : <Button label="Turn on" small onPress={turnOnAlerts} />} />
            <Row title="Calls ring full screen" subtitle={fullScreen ? "Calls light up the screen, even when locked" : "Off: calls only show as a notification"}
              right={fullScreen ? <T weight="semibold" style={{ color: colors.online }}>On</T> : <Button label="Allow" small onPress={() => incomingCall.openFullScreenIntentSettings()} />} />
          </Card>
        </View>

        <View>
          <SectionLabel>Account</SectionLabel>
          <Card>
            <Row first title="Recovery phrase" subtitle={account?.backedUp ? "Saved" : "Not saved yet"} onPress={onPhrase}
              right={<Icon name="chevron" size={18} color={colors.muted} />} />
            <Row title="Sign out" subtitle="Removes your account and chats from this phone" onPress={signOut} />
            <Row title={busy ? "Deleting…" : "Delete account"} subtitle="Frees your username on TimbaChat" danger onPress={busy ? undefined : remove} />
          </Card>
        </View>

        <T style={styles.version}>TimbaChat {Constants.expoConfig?.version || ""}</T>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, paddingTop: 12, gap: 18, paddingBottom: 40 },
  title: { fontSize: 34, paddingHorizontal: 4 },
  profile: { flexDirection: "row", gap: 14, alignItems: "center", paddingHorizontal: 6 },
  backup: { borderRadius: 20, backgroundColor: colors.accentSoft, padding: 16, gap: 10 },
  version: { textAlign: "center", color: colors.faint, fontSize: 13 },
});
