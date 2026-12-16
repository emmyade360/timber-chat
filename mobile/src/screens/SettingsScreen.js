import Constants from "expo-constants";
import { useEffect, useState } from "react";
import { Alert, AppState, Linking, ScrollView, StyleSheet, View } from "react-native";
import { incomingCall } from "../../modules/incoming-call";
import { useApp, useClientEvents } from "../app/AppContext";
import { needsAutoStart, useDelivery } from "../services/delivery";
import { askForNotifications, notificationsAllowed, registerDevice } from "../services/push";
import { Avatar, Button, Card, ConnectionDot, Row, Screen, SectionLabel, T, Toggle } from "../ui/components";
import Icon from "../ui/Icon";
import { colors } from "../ui/theme";

export default function SettingsScreen({ onPhrase }) {
  const { account, services, actions } = useApp();
  const [hideLastSeen, setHideLastSeen] = useState(null);
  const [alerts, setAlerts] = useState(null);
  const [fullScreen, setFullScreen] = useState(true);
  const delivery = useDelivery(services?.session);
  const [busy, setBusy] = useState(false);
  const [savingPrivacy, setSavingPrivacy] = useState(false);
  useClientEvents(["status"]);

  useEffect(() => {
    let active = true;
    const loadPrivacy = () => services?.session.authed("/api/me").then((me) => { if (active) setHideLastSeen(me.hide_last_seen); }).catch(() => {});
    loadPrivacy();
    const stop = services?.client.subscribe((type, status) => { if (type === "status" && status === "online") loadPrivacy(); });
    const refresh = () => {
      notificationsAllowed().then(setAlerts).catch(() => {});
      setFullScreen(incomingCall.canUseFullScreenIntent());
    };
    refresh();
    // Permissions change in system settings while the app is in the background.
    const sub = AppState.addEventListener("change", (state) => { if (state === "active") refresh(); });
    return () => { active = false; stop?.(); sub.remove(); };
  }, [services]);

  const toggleLastSeen = async (show) => {
    if (savingPrivacy || hideLastSeen === null) return;
    const previous = hideLastSeen;
    setSavingPrivacy(true);
    setHideLastSeen(!show);
    try {
      await services.session.authed("/api/me/privacy", { method: "PATCH", body: { hide_last_seen: !show } });
    } catch {
      setHideLastSeen(previous);
      Alert.alert("Couldn't save that", "Check your connection and try again.");
    } finally {
      setSavingPrivacy(false);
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
        <View style={styles.heading}>
          <View style={{ flex: 1 }}>
            <T weight="heavy" style={styles.title} accessibilityRole="header">Settings</T>
            <T style={styles.subtitle}>Your space. Your preferences.</T>
          </View>
          <ConnectionDot status={services?.client.status} />
        </View>
        <Card style={styles.profile}>
          <Avatar name={account?.username || "?"} size={64} />
          <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
            <T weight="bold" style={{ fontSize: 20 }} numberOfLines={1}>@{account?.username}</T>
            <T style={{ fontSize: 13, color: colors.muted }}>Personal account</T>
            <T weight="medium" style={{ fontSize: 12, color: account?.backedUp ? colors.online : colors.accent }}>{account?.backedUp ? "Recovery phrase saved" : "Recovery backup needed"}</T>
          </View>
        </Card>

        {!account?.backedUp ? (
          <View style={styles.backup}>
            <View style={{ flexDirection: "row", gap: 10, alignItems: "center" }}>
              <Icon name="key" />
              <T weight="bold" style={{ fontSize: 16, flex: 1 }}>Save your recovery phrase</T>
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
              right={hideLastSeen === null ? <T style={styles.subtitle}>Loading…</T> : <Toggle label="Show last seen" disabled={savingPrivacy} value={!hideLastSeen} onValueChange={toggleLastSeen} />} />
          </Card>
        </View>

        <View>
          <SectionLabel>Notifications</SectionLabel>
          <Card>
            <Row first title="Message alerts" subtitle={alerts ? "\"New message from …\", never the text" : "Off: you only see messages with the app open"}
              right={alerts ? <T weight="semibold" style={{ color: colors.online }}>On</T> : <Button label="Turn on" small onPress={turnOnAlerts} />} />
            <Row title="Run in the background" subtitle={delivery.battery ? "Battery saving won't hold messages back" : "Battery saving may delay messages and calls"}
              right={delivery.battery ? <T weight="semibold" style={{ color: colors.online }}>On</T> : <Button label="Allow" small onPress={delivery.actions.allowBackground} />} />
            {needsAutoStart ? <Row title="Auto-start" subtitle="Let messages and calls arrive after a restart" onPress={delivery.actions.openAutoStart}
              right={<Icon name="chevron" size={18} color={colors.muted} />} /> : null}
            <Row title="Calls ring full screen" subtitle={fullScreen ? "Calls light up the screen, even when locked" : "Off: calls only show as a notification"}
              right={fullScreen ? <T weight="semibold" style={{ color: colors.online }}>On</T> : <Button label="Allow" small onPress={() => incomingCall.openFullScreenIntentSettings()} />} />
          </Card>
        </View>

        <View>
          <SectionLabel>Security & recovery</SectionLabel>
          <Card>
            <Row first title="Recovery phrase" subtitle={account?.backedUp ? "Saved" : "Not saved yet"} onPress={onPhrase}
              right={<Icon name="chevron" size={18} color={colors.muted} />} />
          </Card>
        </View>

        <View>
          <SectionLabel>Account management</SectionLabel>
          <Card>
            <Row first title="Sign out" subtitle="Removes your account and chats from this phone" onPress={signOut} />
            <Row title={busy ? "Deleting…" : "Delete account"} subtitle="Frees your username on TimbaChat" danger onPress={busy ? undefined : remove} />
          </Card>
        </View>

        <T style={styles.version}>TimbaChat {Constants.expoConfig?.version || ""}</T>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: 20, paddingTop: 12, gap: 24, paddingBottom: 40 },
  heading: { flexDirection: "row", alignItems: "center" },
  title: { fontSize: 32, letterSpacing: -0.8 },
  subtitle: { fontSize: 13, lineHeight: 20, color: colors.muted, marginTop: 4 },
  profile: { flexDirection: "row", gap: 16, alignItems: "center", padding: 20 },
  backup: { borderRadius: 20, borderWidth: 1, borderColor: "#CCD6F5", backgroundColor: colors.accentSoft, padding: 20, gap: 14 },
  version: { textAlign: "center", color: colors.faint, fontSize: 13 },
});
