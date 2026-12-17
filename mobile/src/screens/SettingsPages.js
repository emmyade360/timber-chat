// The pages behind each row of the Profile tab.
import { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { incomingCall } from "../../modules/incoming-call";
import { useApp } from "../app/AppContext";
import { AUTO_LOCK } from "../core/appLock";
import { appLock, useAppLock } from "../services/appLock";
import { useMe } from "../services/me";
import { usePermissions } from "../services/permissions";
import { readReceiptsOn, setReadReceipts } from "../services/prefs";
import { Button, Card, Header, LinkRow, PermissionCard, Row, Screen, T, Toggle } from "../ui/components";
import PinPad from "../ui/PinPad";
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

/** Everyone this account has blocked, with a way to let them back in. */
function BlockedPage({ onBack }) {
  const { services } = useApp();
  const [blocked, setBlocked] = useState(null);
  const [busy, setBusy] = useState(null);

  useEffect(() => {
    let active = true;
    services?.client.blocks().then((list) => { if (active) setBlocked(list); }).catch(() => { if (active) setBlocked([]); });
    return () => { active = false; };
  }, [services]);

  const unblock = (person) => Alert.alert(
    `Unblock ${person.username}?`,
    "They will be able to find you again and send a contact request.",
    [{ text: "Cancel", style: "cancel" }, { text: "Unblock", onPress: async () => {
      setBusy(person.id);
      try {
        await services.client.unblock(person.id);
        setBlocked((list) => list.filter((p) => p.id !== person.id));
      } catch {
        Alert.alert("Couldn't unblock", "Check your connection and try again.");
      } finally {
        setBusy(null);
      }
    } }],
  );

  return (
    <Page title="Blocked" onBack={onBack} note="Blocked people can't message or call you, and don't see you in search or Explore. They aren't told.">
      {blocked === null ? <T style={styles.muted}>Loading…</T> : null}
      {blocked?.length === 0 ? <T style={styles.note}>{"You haven't blocked anyone."}</T> : null}
      {blocked?.length ? (
        <Card>
          {blocked.map((person, index) => (
            <Row key={person.id} first={index === 0} title={`@${person.username}`}
              right={<Button label={busy === person.id ? "…" : "Unblock"} small variant="secondary" onPress={() => unblock(person)} />} />
          ))}
        </Card>
      ) : null}
    </Page>
  );
}

function PrivacyPage({ onBack, onExplore, onBlocked }) {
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

  const showOnline = (show) => save({ hide_online: !show }, () =>
    services.session.authed("/api/me/privacy", { method: "PATCH", body: { hide_online: !show } }));

  const leaveExplore = () => save({ explore: false }, () => services.session.authed("/api/explore", { method: "DELETE" }));

  const toggleReceipts = (on) => {
    setReadReceipts(on);
    setReceipts(on);
  };

  return (
    <Page title="Privacy" onBack={onBack} note="Your messages are sealed on your phone. TimberChat's server can't read them, and keeps nothing once they're delivered.">
      <Card>
        <Row first title="Show last seen" subtitle="Contacts see when you were last online"
          right={me ? <Toggle label="Show last seen" disabled={saving} value={!me.hide_last_seen} onValueChange={showLastSeen} /> : <T style={styles.muted}>…</T>} />
        <Row title="Show when you're online" subtitle="Contacts see the green dot while you're in TimberChat"
          right={me ? <Toggle label="Show when you're online" disabled={saving} value={!me.hide_online} onValueChange={showOnline} /> : <T style={styles.muted}>…</T>} />
        <Row title="Read receipts" subtitle={receipts ? "Blue ticks: people see when you've read their messages" : "Off: you don't send or see blue ticks"}
          right={<Toggle label="Read receipts" value={receipts} onValueChange={toggleReceipts} />} />
      </Card>
      <Card>
        <Row first title="Show me in Explore" subtitle={me?.explore ? "People nearby can find you and send a request" : "Off: only people who know your username can find you"}
          right={me?.explore
            ? <Toggle label="Show me in Explore" disabled={saving} value onValueChange={(on) => { if (!on) leaveExplore(); }} />
            : <Button label="Set up" small onPress={onExplore} />} />
      </Card>
      <Card>
        <LinkRow first icon="shield" title="Blocked" summary="People who can't reach you" onPress={onBlocked} />
      </Card>
    </Page>
  );
}

const NOTIFY_ROWS = [
  { key: "messages", title: "Messages and reactions", on: "Messages and reactions notify you, with Reply", off: "Off: messages and reactions wait in the app" },
  { key: "preview", title: "Show message text", on: "The text appears in the notification", off: "Off: it just says \"New message\"" },
  { key: "requests", title: "Contact requests", on: "When someone wants to connect, or accepts", off: "Off: see them in the app" },
  { key: "calls", title: "Calls ring", on: "Full screen with your ringtone", off: "Off: a missed-call notification instead" },
  { key: "updates", title: "App updates", on: "When a new TimberChat download is ready", off: "Off: check for updates in the app" },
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
    <Page title="Permissions" onBack={onBack} note="Allowed ones can be changed in Android's settings for TimberChat. Tap one to go there.">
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

/**
 * Turning the lock on, off, or changing the PIN, one keypad at a time:
 * "off" and "check" ask for the current PIN; "new" then "confirm" set one.
 */
function PinFlow({ mode, onDone, onCancel }) {
  const [step, setStep] = useState(mode === "on" ? "new" : "check");
  const [first, setFirst] = useState(null);
  const [mismatch, setMismatch] = useState(false);
  const copy = {
    check: ["Enter your current PIN", mode === "off" ? "to turn the lock off" : "before choosing a new one"],
    new: ["Choose a 4-digit PIN", "You'll type it to open TimberChat"],
    confirm: ["Type it again", "to make sure it's right"],
  }[step];

  const complete = async (pin) => {
    if (step === "check") {
      const result = await appLock.unlock(pin);
      if (!result.ok) return result;
      if (mode === "off") {
        await appLock.turnOff();
        onDone("The lock is off");
        return { ok: true };
      }
      setStep("new");
      return { ok: true };
    }
    if (step === "new") {
      setMismatch(false);
      setFirst(pin);
      setStep("confirm");
      return { ok: true };
    }
    if (pin !== first) {
      setMismatch(true);
      setStep("new");
      setFirst(null);
      return { ok: true }; // the new keypad below says why
    }
    if (mode === "on") await appLock.turnOn(pin);
    else await appLock.changePin(pin);
    onDone(mode === "on" ? "The lock is on" : "Your PIN is changed");
    return { ok: true };
  };

  return (
    <Screen>
      <Header title="App lock" onBack={onCancel} />
      {/* A new keypad per step, so each starts empty. */}
      <PinPad key={step} title={copy[0]} subtitle={copy[1]} onComplete={complete}
        initialWaitMs={step === "check" ? appLock.waitLeft() : 0}
        initialError={step === "new" && mismatch ? "Those didn't match. Choose your PIN again." : null} />
    </Screen>
  );
}

function SecurityPage({ onBack, onPhrase }) {
  const { account } = useApp();
  const lock = useAppLock();
  const [flow, setFlow] = useState(null); // "on" | "off" | "change"
  const [done, setDone] = useState(null);

  if (flow) {
    return <PinFlow mode={flow} onCancel={() => setFlow(null)} onDone={(message) => { setFlow(null); setDone(message); }} />;
  }

  return (
    <Page title="Security & recovery" onBack={onBack}
      note="There's no password. Your account is a key kept on this phone; the 12 words rebuild it on a new phone. Chats themselves are never backed up.">
      <Card>
        <Row first title="App lock" subtitle={lock.enabled ? "A 4-digit PIN opens TimberChat. Calls can still be answered." : "Off: anyone holding your phone can open TimberChat"}
          right={<Toggle label="App lock" value={lock.enabled} onValueChange={(on) => { setDone(null); setFlow(on ? "on" : "off"); }} />} />
        {lock.enabled ? (
          <>
            <View style={styles.lockAfter}>
              <T weight="semibold" style={{ fontSize: 15 }}>Lock automatically</T>
              <View style={styles.choices} accessibilityRole="radiogroup">
                {AUTO_LOCK.map((option) => {
                  const on = lock.autoLockMs === option.ms;
                  return (
                    <Pressable key={option.ms} onPress={() => appLock.setOptions({ autoLockMs: option.ms })}
                      accessibilityRole="radio" accessibilityState={{ selected: on }}
                      style={[styles.choice, on && styles.choiceOn]}>
                      <T weight={on ? "bold" : "medium"} style={{ fontSize: 13, color: on ? colors.onAccent : colors.ink }}>{option.label}</T>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            <Row title="Hide in recent apps" subtitle="Chats don't show in the app switcher. This also blocks screenshots."
              right={<Toggle label="Hide in recent apps" value={lock.hideInRecents} onValueChange={(on) => appLock.setOptions({ hideInRecents: on })} />} />
            <LinkRow icon="key" title="Change PIN" summary="Check the current PIN, then choose a new one" onPress={() => { setDone(null); setFlow("change"); }} />
          </>
        ) : null}
      </Card>
      {done ? <T style={styles.done} accessibilityLiveRegion="polite">{done}.</T> : null}
      <Card>
        <LinkRow first icon="key" title="Recovery phrase" summary={account?.backedUp ? "Saved. View it again" : "Not saved yet. Write it down now"} onPress={onPhrase} />
      </Card>
      {lock.enabled ? <T style={styles.note}>Forgot the PIN? The lock screen can turn it off with your 12-word recovery phrase.</T> : null}
    </Page>
  );
}

function AccountPage({ onBack }) {
  const { account, actions } = useApp();
  const [busy, setBusy] = useState(false);

  const signOut = () => Alert.alert(
    "Sign out of TimberChat?",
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
          Alert.alert("Couldn't delete your account", "TimberChat needs a connection for this. Try again when you're online.");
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
        <LinkRow icon="trash" danger title={busy ? "Deleting…" : "Delete account"} summary="Frees your username on TimberChat" onPress={busy ? undefined : remove} right={null} />
      </Card>
    </Page>
  );
}

export default function SettingsPage({ page, onBack, onPhrase, onExplore, onBlocked }) {
  if (page === "privacy") return <PrivacyPage onBack={onBack} onExplore={onExplore} onBlocked={onBlocked} />;
  if (page === "blocked") return <BlockedPage onBack={onBack} />;
  if (page === "notifications") return <NotificationsPage onBack={onBack} />;
  if (page === "permissions") return <PermissionsPage onBack={onBack} />;
  if (page === "security") return <SecurityPage onBack={onBack} onPhrase={onPhrase} />;
  return <AccountPage onBack={onBack} />;
}

const styles = StyleSheet.create({
  body: { padding: 16, paddingTop: 4, gap: 14, paddingBottom: 32 },
  note: { fontSize: 13, lineHeight: 19, color: colors.muted, paddingHorizontal: 6 },
  done: { fontSize: 14, color: colors.online, paddingHorizontal: 6 },
  lockAfter: { paddingHorizontal: 18, paddingVertical: 16, gap: 10, borderTopWidth: 1, borderTopColor: colors.line },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choice: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999, backgroundColor: colors.field, minHeight: 40, justifyContent: "center" },
  choiceOn: { backgroundColor: colors.accent },
  muted: { color: colors.muted },
  allowed: { flexDirection: "row", alignItems: "center", gap: 4 },
  allowButton: { height: 30, paddingHorizontal: 14, borderRadius: 15, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
});
