// The pages behind each row of the Profile tab.
import { useState } from "react";
import { Alert, ScrollView, StyleSheet, View } from "react-native";
import { incomingCall } from "../../modules/incoming-call";
import { useApp } from "../app/AppContext";
import { useMe } from "../services/me";
import { usePermissions } from "../services/permissions";
import { readReceiptsOn, setReadReceipts } from "../services/prefs";
import { Button, Card, Header, LinkRow, PermissionCard, Row, Screen, T, Toggle } from "../ui/components";
import Icon from "../ui/Icon";
import { colors } from "../ui/theme";

function Page({ title, onBack, children, note }) {
  return (
    <Screen>
      <Header title={title} onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body}>
        {children}
        {note ? <T style={styles.note}>{note}</T> : null}
      </ScrollView>
    </Screen>
  );
}

function PrivacyPage({ onBack, onExplore }) {
  const { services } = useApp();
  const { me, patch } = useMe(services);
  const [receipts, setReceipts] = useState(readReceiptsOn);
  const [saving, setSaving] = useState(false);

  const save = async (changes, request) => {
    const previous = me;
    patch(changes);
    setSaving(true);
    try {
      await request();
    } catch {
      patch(previous || {});
      Alert.alert("Couldn't save that", "Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const showLastSeen = (show) => save({ hide_last_seen: !show }, () =>
    services.session.authed("/api/me/privacy", { method: "PATCH", body: { hide_last_seen: !show } }));

  const leaveExplore = () => save({ explore: false }, () => services.session.authed("/api/explore", { method: "DELETE" }));

  const toggleReceipts = (on) => {
    setReadReceipts(on);
    setReceipts(on);
  };

  return (
    <Page title="Privacy" onBack={onBack} note="Your messages are sealed on your phone. TimbaChat's server can't read them, and keeps nothing once they're delivered.">
      <Card>
        <Row first title="Show last seen" subtitle="Contacts see when you were last online"
          right={me ? <Toggle label="Show last seen" disabled={saving} value={!me.hide_last_seen} onValueChange={showLastSeen} /> : <T style={styles.muted}>…</T>} />
        <Row title="Read receipts" subtitle={receipts ? "Blue ticks: people see when you've read their messages" : "Off: you don't send or see blue ticks"}
          right={<Toggle label="Read receipts" value={receipts} onValueChange={toggleReceipts} />} />
      </Card>
      <Card>
        <Row first title="Show me in Explore" subtitle={me?.explore ? "People nearby can find you and send a request" : "Off: only people who know your username can find you"}
          right={me?.explore
            ? <Toggle label="Show me in Explore" disabled={saving} value onValueChange={(on) => { if (!on) leaveExplore(); }} />
            : <Button label="Set up" small onPress={onExplore} />} />
      </Card>
    </Page>
  );
}

const NOTIFY_ROWS = [
  { key: "messages", title: "Messages", on: "A notification for each chat, with Reply", off: "Off: messages wait in the app" },
  { key: "preview", title: "Show message text", on: "The text appears in the notification", off: "Off: it just says \"New message\"" },
  { key: "requests", title: "Contact requests", on: "When someone wants to connect, or accepts", off: "Off: see them in the app" },
  { key: "calls", title: "Calls ring", on: "Full screen with your ringtone", off: "Off: a missed-call notification instead" },
];

function NotificationsPage({ onBack }) {
  const { services } = useApp();
  const permissions = usePermissions(services?.session);
  const [settings, setSettings] = useState(incomingCall.getNotifySettings);

  const set = (key, on) => {
    incomingCall.setNotifySetting(key, on);
    setSettings((current) => ({ ...current, [key]: on }));
  };

  return (
    <Page title="Notifications" onBack={onBack}>
      {permissions.loaded && !permissions.allowed.notifications ? (
        <PermissionCard icon="bell" title="Notifications are off" body="Allow them so these settings can work" onPress={() => permissions.allow("notifications")} />
      ) : null}
      <Card>
        {NOTIFY_ROWS.map((row, index) => (
          <Row key={row.key} first={index === 0} title={row.title} subtitle={settings[row.key] ? row.on : row.off}
            right={<Toggle label={row.title} value={!!settings[row.key]} disabled={row.key === "preview" && !settings.messages}
              onValueChange={(on) => set(row.key, on)} />} />
        ))}
      </Card>
    </Page>
  );
}

function PermissionsPage({ onBack }) {
  const { services } = useApp();
  const permissions = usePermissions(services?.session);
  return (
    <Page title="Permissions" onBack={onBack} note="Allowed ones can be changed in Android's settings for TimbaChat. Tap one to go there.">
      <Card>
        {permissions.items.map((item, index) => {
          const allowed = permissions.allowed[item.key];
          return (
            <LinkRow key={item.key} first={index === 0} icon={item.icon} title={item.title} summary={item.body}
              onPress={() => (allowed ? permissions.manage(item.key) : permissions.allow(item.key))}
              right={!permissions.loaded ? null : allowed
                ? <View style={styles.allowed}><Icon name="check" size={14} color={colors.online} strokeWidth={2.4} /><T weight="semibold" style={{ fontSize: 12, color: colors.online }}>Allowed</T></View>
                : <View style={styles.allowButton}><T weight="bold" style={{ fontSize: 12, color: colors.onAccent }}>Allow</T></View>} />
          );
        })}
      </Card>
    </Page>
  );
}

function SecurityPage({ onBack, onPhrase }) {
  const { account } = useApp();
  return (
    <Page title="Security & recovery" onBack={onBack}
      note="There's no password. Your account is a key kept on this phone; the 12 words rebuild it on a new phone. Chats themselves are never backed up.">
      <Card>
        <LinkRow first icon="key" title="Recovery phrase" summary={account?.backedUp ? "Saved. View it again" : "Not saved yet. Write it down now"} onPress={onPhrase} />
      </Card>
    </Page>
  );
}

function AccountPage({ onBack }) {
  const { account, actions } = useApp();
  const [busy, setBusy] = useState(false);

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
    <Page title="Account" onBack={onBack}>
      <Card>
        <Row first title="Username" subtitle="How people find you" right={<T weight="semibold">@{account?.username}</T>} />
      </Card>
      <Card>
        <LinkRow first icon="logout" title="Sign out" summary="Removes your account and chats from this phone" onPress={signOut} right={null} />
        <LinkRow icon="trash" danger title={busy ? "Deleting…" : "Delete account"} summary="Frees your username on TimbaChat" onPress={busy ? undefined : remove} right={null} />
      </Card>
    </Page>
  );
}

export default function SettingsPage({ page, onBack, onPhrase, onExplore }) {
  if (page === "privacy") return <PrivacyPage onBack={onBack} onExplore={onExplore} />;
  if (page === "notifications") return <NotificationsPage onBack={onBack} />;
  if (page === "permissions") return <PermissionsPage onBack={onBack} />;
  if (page === "security") return <SecurityPage onBack={onBack} onPhrase={onPhrase} />;
  return <AccountPage onBack={onBack} />;
}

const styles = StyleSheet.create({
  body: { padding: 16, paddingTop: 4, gap: 14, paddingBottom: 32 },
  note: { fontSize: 13, lineHeight: 19, color: colors.muted, paddingHorizontal: 6 },
  muted: { color: colors.muted },
  allowed: { flexDirection: "row", alignItems: "center", gap: 4 },
  allowButton: { height: 30, paddingHorizontal: 14, borderRadius: 15, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
});
