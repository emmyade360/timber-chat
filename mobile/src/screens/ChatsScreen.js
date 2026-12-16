import { useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, TextInput, View } from "react-native";
import { useApp, useClientEvents } from "../app/AppContext";
import { Avatar, Button, ConnectionNote, IconButton, Screen, T } from "../ui/components";
import Icon, { Ticks } from "../ui/Icon";
import { colors, fonts, formatTime } from "../ui/theme";

export default function ChatsScreen({ onOpen, onFindPeople, onSettings, requestCount }) {
  const { services } = useApp();
  useClientEvents(["messages", "contacts", "status"]);
  const [query, setQuery] = useState("");
  const rows = services ? services.repo.conversations() : [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(({ contact, last }) => contact.username.includes(q) || (last?.body || "").toLowerCase().includes(q));
  }, [rows, query]);

  return (
    <Screen edges={["top"]}>
      <View style={styles.top}>
        <View style={styles.topRow}>
          <T weight="heavy" style={styles.title} accessibilityRole="header">Chats</T>
          <IconButton name="gear" label="Settings" onPress={onSettings} />
        </View>
        <View style={styles.search}>
          <Icon name="search" size={18} color={colors.muted} />
          <TextInput value={query} onChangeText={setQuery} placeholder="Search chats" placeholderTextColor={colors.muted}
            accessibilityLabel="Search chats" style={styles.searchInput} autoCorrect={false} />
        </View>
      </View>
      <ConnectionNote status={services?.client.status} />
      {requestCount > 0 ? (
        <Pressable onPress={onFindPeople} style={styles.requests} accessibilityRole="button">
          <Icon name="people" size={20} color={colors.ink} />
          <T style={{ flex: 1, fontSize: 14 }}><T weight="bold" style={{ fontSize: 14 }}>{requestCount} contact request{requestCount > 1 ? "s" : ""}</T> waiting for you</T>
          <Icon name="chevron" size={18} color={colors.muted} />
        </Pressable>
      ) : null}
      <FlatList
        data={filtered}
        keyExtractor={(row) => row.contact.id}
        contentContainerStyle={!filtered.length && styles.emptyWrap}
        ListEmptyComponent={
          query ? <T style={styles.emptyText}>No chats match "{query}".</T> : (
            <View style={{ gap: 16, alignItems: "center" }}>
              <T weight="bold" style={{ fontSize: 18 }}>No chats yet</T>
              <T style={styles.emptyText}>Find people by their username. Once they accept, you can chat and call.</T>
              <Button label="Find people" onPress={onFindPeople} small />
            </View>
          )
        }
        renderItem={({ item: { contact, last, unread } }) => (
          <Pressable onPress={() => onOpen(contact.conversation_id)} style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.field }]}
            accessibilityRole="button" accessibilityLabel={`${contact.username}${unread ? `, ${unread} unread` : ""}`}>
            <View>
              <Avatar name={contact.username} />
              {contact.online ? <View style={styles.onlineDot} /> : null}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <View style={styles.line}>
                <T weight="semibold" style={{ fontSize: 16, flexShrink: 1 }} numberOfLines={1}>{contact.username}{contact.removed ? " (removed)" : ""}</T>
                <T style={{ fontSize: 12, color: unread ? colors.accent : colors.muted }}>{formatTime(last?.created_at)}</T>
              </View>
              <View style={styles.line}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flex: 1, minWidth: 0 }}>
                  {last?.mine ? <Ticks status={last.status} color={colors.muted} readColor={colors.accent} /> : null}
                  <T style={{ fontSize: 14, color: colors.muted, flexShrink: 1 }} numberOfLines={1}>
                    {last ? (last.status === "undecryptable" ? "Message couldn't be opened" : last.body) : "Say hello"}
                  </T>
                </View>
                {unread ? <View style={styles.unread}><T weight="bold" style={{ color: "#FFFFFF", fontSize: 12 }}>{unread}</T></View> : null}
              </View>
            </View>
          </Pressable>
        )}
      />
      <Pressable onPress={onFindPeople} style={styles.fab} accessibilityRole="button" accessibilityLabel="New chat">
        <Icon name="plus" size={26} color="#FFFFFF" strokeWidth={2.2} />
      </Pressable>
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8, gap: 12 },
  topRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { fontSize: 34 },
  search: { height: 46, borderRadius: 999, backgroundColor: colors.field, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16 },
  searchInput: { flex: 1, fontSize: 15, fontFamily: fonts.regular, color: colors.ink, paddingVertical: 0 },
  requests: { marginHorizontal: 20, marginVertical: 8, padding: 14, borderRadius: 20, backgroundColor: colors.accentSoft, flexDirection: "row", alignItems: "center", gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 20, paddingVertical: 11 },
  line: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  onlineDot: { position: "absolute", right: 0, bottom: 1, width: 14, height: 14, borderRadius: 7, backgroundColor: colors.online, borderWidth: 2, borderColor: colors.ground },
  unread: { minWidth: 22, height: 22, borderRadius: 11, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
  emptyWrap: { flexGrow: 1, justifyContent: "center", padding: 32 },
  emptyText: { textAlign: "center", color: colors.muted, fontSize: 15, lineHeight: 22 },
  fab: { position: "absolute", right: 20, bottom: 20, width: 58, height: 58, borderRadius: 29, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
});
