import { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useApp, useClientEvents } from "../app/AppContext";
import { Avatar, Button, Card, IconButton, Screen, SectionLabel, T } from "../ui/components";
import Icon from "../ui/Icon";
import { colors, fonts, lastSeenText } from "../ui/theme";

function Person({ name, subtitle, right, onPress, onLongPress, first }) {
  return (
    <Pressable onPress={onPress} onLongPress={onLongPress} disabled={!onPress && !onLongPress} accessibilityRole={onPress ? "button" : undefined}
      style={({ pressed }) => [styles.person, !first && styles.divider, pressed && { backgroundColor: colors.field }]}>
      <Avatar name={name} size={44} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T weight="semibold" style={{ fontSize: 16 }} numberOfLines={1}>{name}</T>
        {subtitle ? <T style={{ fontSize: 13, color: colors.muted }} numberOfLines={1}>{subtitle}</T> : null}
      </View>
      {right}
    </Pressable>
  );
}

export default function PeopleScreen({ onOpen, onBack }) {
  const { services } = useApp();
  useClientEvents(["contacts", "requests"]);
  const client = services?.client;
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(null);
  const [message, setMessage] = useState(null);
  const requests = client?.requests || { received: [], sent: [] };
  const contacts = services?.repo.contacts() || [];

  useEffect(() => { client?.refreshContacts().catch(() => {}); }, [client]);

  useEffect(() => {
    let active = true;
    const q = query.trim().replace(/^@/, "");
    if (q.length < 2) {
      return undefined;
    }
    const timer = setTimeout(() => {
      client.search(q).then((value) => { if (active) setResults(value); }).catch(() => { if (active) setResults([]); }).finally(() => { if (active) setSearching(false); });
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [query, client]);

  const changeQuery = (value) => {
    setQuery(value);
    setResults([]);
    setSearching(value.trim().replace(/^@/, "").length >= 2);
  };

  const act = async (key, work, done) => {
    setBusy(key);
    setMessage(null);
    try {
      await work();
      if (done) setMessage(done);
    } catch (e) {
      setMessage(e.message || "That didn't work. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const add = (user) => act(user.id, async () => {
    const result = await client.requestContact(user.id);
    setResults((list) => list.map((u) => (u.id === user.id ? { ...u, relation: "pending" } : u)));
    await client.refreshContacts();
    if (result?.last_chance) setMessage(`Request sent. If ${user.username} declines again, you won't be able to ask a third time.`);
  }, `Request sent to ${user.username}.`);

  const respond = (request, approve) => act(request.id, async () => {
    await client.respond(request.id, approve);
    setResults((list) => list.map((u) => (u.id === request.user_id ? { ...u, relation: approve ? "friends" : "none" } : u)));
  }, approve ? `You and ${request.username} are connected.` : null);

  const remove = (contact) => Alert.alert(
    contact.username,
    "Remove them as a contact, or block them so they can't message, call or find you.",
    [
      { text: "Cancel", style: "cancel" },
      { text: "Remove contact", onPress: () => act(contact.id, () => client.removeContact(contact.id)) },
      { text: "Block", style: "destructive", onPress: () => confirmBlock(contact) },
    ],
  );

  const confirmBlock = (contact) => Alert.alert(
    `Block ${contact.username}?`,
    "They can't message or call you, and won't find you in search or Explore. They aren't told. Your chat stays on this phone.",
    [
      { text: "Cancel", style: "cancel" },
      { text: "Block", style: "destructive", onPress: () => act(contact.id, () => client.block(contact.id), `${contact.username} is blocked.`) },
    ],
  );

  const actionFor = (user) => {
    if (user.relation === "friends") {
      const contact = contacts.find((c) => c.id === user.id);
      return <Button label="Message" small variant="secondary" onPress={() => contact && onOpen(contact.conversation_id)} />;
    }
    if (user.relation === "pending") return <T weight="semibold" style={{ color: colors.muted, fontSize: 14 }}>Requested</T>;
    if (user.relation === "incoming") {
      const request = requests.received.find((r) => r.user_id === user.id);
      return <Button label="Accept" small busy={busy === request?.id} onPress={() => request && respond(request, true)} />;
    }
    return <Button label="Add" small busy={busy === user.id} onPress={() => add(user)} />;
  };

  return (
    <Screen edges={["top"]}>
      <View style={styles.top}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginLeft: onBack ? -12 : 0 }}>
          {onBack ? <IconButton name="back" label="Back" onPress={onBack} /> : null}
          <T weight="heavy" style={styles.title} accessibilityRole="header">People</T>
        </View>
        <View style={styles.search}>
          <Icon name="search" size={18} color={colors.muted} />
          <TextInput value={query} onChangeText={changeQuery} placeholder="Find by username" placeholderTextColor={colors.muted}
            autoCapitalize="none" autoCorrect={false} accessibilityLabel="Find by username" style={styles.searchInput} />
        </View>
        {message ? <T style={{ fontSize: 14, color: colors.muted }} accessibilityLiveRegion="polite">{message}</T> : null}
      </View>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {query.trim().length >= 2 ? (
          <View>
            <SectionLabel>Search</SectionLabel>
            <Card>
              {results.length ? results.map((user, i) => <Person key={user.id} first={i === 0} name={user.username} right={actionFor(user)} />)
                : <T style={styles.empty}>{searching ? "Searching…" : "No one with that username."}</T>}
            </Card>
          </View>
        ) : null}

        {requests.received.length ? (
          <View>
            <SectionLabel>Requests</SectionLabel>
            <Card>
              {requests.received.map((request, i) => (
                <Person key={request.id} first={i === 0} name={request.username} subtitle="wants to connect" right={
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <Button label="Decline" small variant="secondary" disabled={busy === request.id} onPress={() => respond(request, false)} />
                    <Button label="Accept" small busy={busy === request.id} onPress={() => respond(request, true)} />
                  </View>
                } />
              ))}
            </Card>
          </View>
        ) : null}

        <View>
          <SectionLabel>Contacts</SectionLabel>
          <Card>
            {contacts.length ? contacts.map((contact, i) => (
              <Person key={contact.id} first={i === 0} name={contact.username} subtitle={lastSeenText(contact) || " "}
                onPress={() => onOpen(contact.conversation_id)} onLongPress={() => remove(contact)}
                right={contact.online ? <View style={styles.onlineDot} accessibilityLabel="online" /> : null} />
            )) : <T style={styles.empty}>No contacts yet. Search for a username above.</T>}
          </Card>
          {contacts.length ? <T style={styles.hint}>Press and hold a contact to remove or block them.</T> : null}
        </View>

        {requests.sent.length ? (
          <View>
            <SectionLabel>Waiting for them</SectionLabel>
            <Card>
              {requests.sent.map((request, i) => <Person key={request.id} first={i === 0} name={request.username} subtitle="request sent" />)}
            </Card>
          </View>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8, gap: 12 },
  title: { fontSize: 32, letterSpacing: -0.8 },
  search: { height: 48, borderRadius: 16, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16 },
  searchInput: { flex: 1, fontSize: 15, fontFamily: fonts.regular, color: colors.ink, paddingVertical: 0 },
  body: { padding: 20, gap: 24, paddingBottom: 40 },
  person: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 64 },
  divider: { borderTopWidth: 1, borderTopColor: colors.line },
  empty: { padding: 18, color: colors.muted, fontSize: 15 },
  hint: { fontSize: 12.5, color: colors.muted, paddingHorizontal: 6, marginTop: 8 },
  onlineDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.online },
});
