import { useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, TextInput, View } from "react-native";
import * as Linking from "expo-linking";
import { useApp, useClientEvents } from "../app/AppContext";
import { Avatar, Button, ConnectionDot, Screen, T } from "../ui/components";
import Icon, { Ticks } from "../ui/Icon";
import { colors, fonts, formatTime } from "../ui/theme";
import ReachCard from "./ReachCard";

export default function ChatsScreen({ onOpen, onFindPeople, onSearchMessages, onNewGroup, requestCount, update }) {
  const { services } = useApp();
  const version = useClientEvents(["messages", "contacts", "groups"]);
  useClientEvents(["status"]);
  const [query, setQuery] = useState("");
  // The version is the invalidation signal for the local database snapshot.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => services?.repo.conversations() || [], [services, version]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(({ contact, group, last }) =>
      (contact?.username || group?.name || "").toLowerCase().includes(q) || (last?.body || "").toLowerCase().includes(q));
  }, [rows, query]);

  return (
    <Screen edges={["top"]}>
      <View style={styles.top}>
        <View style={styles.topRow}>
          <T weight="heavy" style={styles.title} accessibilityRole="header">Chats</T>
          <ConnectionDot status={services?.client.status} />
        </View>
        <View style={styles.searchRow}>
          <View style={styles.search}>
            <Icon name="search" size={18} color={colors.muted} />
            <TextInput value={query} onChangeText={setQuery} placeholder="Search chats" placeholderTextColor={colors.muted}
              accessibilityLabel="Search chats" style={styles.searchInput} autoCorrect={false} />
          </View>
          <Pressable onPress={onSearchMessages} accessibilityRole="button" accessibilityLabel="Search messages"
            style={({ pressed }) => [styles.searchMessages, pressed && { opacity: 0.7 }]}>
            <Icon name="chats" size={20} color={colors.accent} />
          </Pressable>
        </View>
      </View>
      {update ? (
        <Pressable style={styles.updateCard} onPress={() => Linking.openURL(update.url).catch(() => {})} accessibilityRole="button"
          accessibilityLabel={`TimberChat ${update.version} is available. Open download page`}>
          <View style={styles.updateIcon}><Icon name="download" size={16} color="#FFFFFF" /></View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T weight="semibold" style={{ fontSize: 14 }}>TimberChat {update.version} is available</T>
            <T style={{ fontSize: 12.5, color: colors.muted }}>Tap to download it from the TimberChat site.</T>
          </View>
          <Icon name="chevron" size={16} color={colors.muted} />
        </Pressable>
      ) : null}
      <FlatList
        data={filtered}
        keyExtractor={(row) => row.group?.id || row.contact.id}
        contentContainerStyle={filtered.length ? styles.list : styles.emptyWrap}
        ListHeaderComponent={<>
          <ReachCard />
          {requestCount > 0 ? (
            <Pressable onPress={onFindPeople} style={styles.requests} accessibilityRole="button">
              <Icon name="people" size={20} color={colors.ink} />
              <T style={{ flex: 1, fontSize: 14 }}><T weight="bold" style={{ fontSize: 14 }}>{requestCount} contact request{requestCount > 1 ? "s" : ""}</T> waiting for you</T>
              <Icon name="chevron" size={18} color={colors.muted} />
            </Pressable>
          ) : null}
        </>}
        ListEmptyComponent={
          query ? <View style={styles.empty}><T style={styles.emptyText}>No chats match “{query}”.</T></View> : (
            <View style={styles.empty}>
              <T weight="bold" style={{ fontSize: 18 }}>No chats yet</T>
              <T style={styles.emptyText}>Find people by their username. Once they accept, you can chat and call.</T>
              <Button label="Find people" onPress={onFindPeople} small />
            </View>
          )
        }
        renderItem={({ item: { contact, group, last, unread } }) => {
          const title = group ? group.name : `${contact.username}${contact.removed ? " (removed)" : ""}`;
          const id = group ? group.id : contact.conversation_id;
          return (
          <Pressable onPress={() => onOpen(id)} style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.field }]}
            accessibilityRole="button" accessibilityLabel={`${title}${group ? ", group" : ""}${unread ? `, ${unread} unread` : ""}`}>
            <View>
              <Avatar name={title} />
              {group ? <View style={styles.groupDot}><Icon name="people" size={11} color="#FFFFFF" strokeWidth={2.4} /></View>
                : contact.online ? <View style={styles.onlineDot} /> : null}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <View style={styles.line}>
                <T weight="semibold" style={{ fontSize: 16, flexShrink: 1 }} numberOfLines={1}>{title}</T>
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
          );
        }}
      />
      <View style={styles.fabs}>
        <Pressable onPress={onNewGroup} style={[styles.fab, styles.fabSecond]} accessibilityRole="button" accessibilityLabel="New group">
          <Icon name="people" size={24} color={colors.accent} strokeWidth={2.2} />
        </Pressable>
        <Pressable onPress={onFindPeople} style={styles.fab} accessibilityRole="button" accessibilityLabel="New chat">
          <Icon name="plus" size={26} color="#FFFFFF" strokeWidth={2.2} />
        </Pressable>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 8, gap: 12 },
  topRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { fontSize: 32, letterSpacing: -0.8 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  searchMessages: { width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  search: { flex: 1, height: 48, borderRadius: 16, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16 },
  searchInput: { flex: 1, fontSize: 15, fontFamily: fonts.regular, color: colors.ink, paddingVertical: 0 },
  requests: { marginHorizontal: 20, marginVertical: 8, padding: 14, borderRadius: 20, backgroundColor: colors.accentSoft, flexDirection: "row", alignItems: "center", gap: 10 },
  list: { paddingTop: 8, paddingBottom: 92 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, paddingVertical: 16, marginHorizontal: 16, marginBottom: 8, borderRadius: 20, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  line: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  onlineDot: { position: "absolute", right: 0, bottom: 1, width: 14, height: 14, borderRadius: 7, backgroundColor: colors.online, borderWidth: 2, borderColor: colors.ground },
  unread: { minWidth: 22, height: 22, borderRadius: 11, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
  emptyWrap: { flexGrow: 1, paddingTop: 8, paddingBottom: 92 },
  empty: { flexGrow: 1, justifyContent: "center", alignItems: "center", gap: 16, padding: 32 },
  emptyText: { textAlign: "center", color: colors.muted, fontSize: 15, lineHeight: 22 },
  fabs: { position: "absolute", right: 20, bottom: 20, alignItems: "center", gap: 12 },
  fab: { width: 58, height: 58, borderRadius: 29, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
  fabSecond: { width: 50, height: 50, borderRadius: 25, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  groupDot: { position: "absolute", right: -2, bottom: -2, width: 20, height: 20, borderRadius: 10, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: colors.ground },
  updateCard: { flexDirection: "row", alignItems: "center", gap: 10, marginHorizontal: 16, marginBottom: 10, padding: 12, borderRadius: 16, backgroundColor: colors.accentSoft },
  updateIcon: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center", backgroundColor: colors.accent },
});
