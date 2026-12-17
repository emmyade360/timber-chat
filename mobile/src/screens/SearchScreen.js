// Search every chat on this phone, and the list of starred messages.
// Messages live only here, so this never asks the server anything.
import { useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, TextInput, View } from "react-native";
import { useApp, useClientEvents } from "../app/AppContext";
import { Avatar, Header, Screen, T } from "../ui/components";
import Icon from "../ui/Icon";
import { colors, fonts } from "../ui/theme";

const when = (ms) => {
  const date = new Date(ms);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return date.toLocaleDateString([], { day: "numeric", month: "short" });
};

/** The matching words, with a little of the message either side. */
function Snippet({ body, query }) {
  const at = query ? body.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return <T style={styles.body} numberOfLines={2}>{body}</T>;
  const start = Math.max(0, at - 24);
  return (
    <T style={styles.body} numberOfLines={2}>
      {start ? "…" : ""}{body.slice(start, at)}
      <T weight="bold" style={{ color: colors.ink }}>{body.slice(at, at + query.length)}</T>
      {body.slice(at + query.length)}
    </T>
  );
}

export default function SearchScreen({ onBack, onOpen, starredOnly = false }) {
  const { services } = useApp();
  const version = useClientEvents(["messages"]);
  const [query, setQuery] = useState("");
  const trimmed = query.trim();

  const results = useMemo(() => {
    if (!services) return [];
    const found = starredOnly ? services.client.starred() : trimmed.length >= 2 ? services.client.searchMessages(trimmed) : [];
    return found.map((message) => ({ message, contact: services.repo.contactByConversation(message.conversation_id) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [services, trimmed, starredOnly, version]);

  const empty = starredOnly
    ? { icon: "star", title: "No starred messages", body: "Press and hold a message, then tap Star to keep it here." }
    : trimmed.length >= 2
      ? { icon: "search", title: "Nothing found", body: `No message contains "${trimmed}".` }
      : { icon: "search", title: "Search your chats", body: "Type at least two letters. Only this phone is searched." };

  return (
    <Screen>
      <Header title={starredOnly ? "Starred messages" : "Search"} onBack={onBack} />
      {!starredOnly ? (
        <View style={styles.searchWrap}>
          <Icon name="search" size={18} color={colors.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search messages"
            placeholderTextColor={colors.faint}
            autoFocus
            autoCorrect={false}
            accessibilityLabel="Search messages"
            style={styles.input}
          />
        </View>
      ) : null}
      <FlatList
        data={results}
        keyExtractor={(item) => item.message.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 24 }}
        ListEmptyComponent={
          <View style={styles.empty}>
            <View style={styles.emptyMark}><Icon name={empty.icon} size={26} color={colors.accent} /></View>
            <T weight="bold" style={{ fontSize: 17 }}>{empty.title}</T>
            <T style={{ fontSize: 14, color: colors.muted, textAlign: "center", lineHeight: 20 }}>{empty.body}</T>
          </View>
        }
        renderItem={({ item }) => (
          <Pressable onPress={() => onOpen(item.message.conversation_id)} accessibilityRole="button"
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.field }]}>
            <Avatar name={item.contact?.username || "?"} size={40} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <View style={styles.rowTop}>
                <T weight="bold" style={{ fontSize: 15, flex: 1 }} numberOfLines={1}>{item.contact?.username || "Removed contact"}</T>
                <T style={{ fontSize: 12, color: colors.muted }}>{when(item.message.created_at)}</T>
              </View>
              <Snippet body={item.message.body || ""} query={starredOnly ? "" : trimmed} />
            </View>
          </Pressable>
        )}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  searchWrap: { flexDirection: "row", alignItems: "center", gap: 10, marginHorizontal: 16, marginBottom: 10, paddingHorizontal: 16, height: 52, borderRadius: 26, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  input: { flex: 1, fontSize: 16, fontFamily: fonts.regular, color: colors.ink },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  body: { fontSize: 14, color: colors.muted, lineHeight: 19 },
  empty: { alignItems: "center", gap: 8, paddingTop: 80, paddingHorizontal: 40 },
  emptyMark: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.accentSoft, alignItems: "center", justifyContent: "center", marginBottom: 4 },
});
