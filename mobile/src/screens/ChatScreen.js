import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useState } from "react";
import { AppState, FlatList, Pressable, StyleSheet, TextInput, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { SafeAreaView } from "react-native-safe-area-context";
import { useApp, useClientEvents } from "../app/AppContext";
import { MAX_MESSAGE_CHARS } from "../core/chat.js";
import { incomingCall } from "../../modules/incoming-call";
import { setOpenConversation } from "../services/push";
import { sounds } from "../services/sounds";
import { Avatar, ConnectionDot, IconButton, T } from "../ui/components";
import Icon, { Ticks } from "../ui/Icon";
import { colors, fonts, lastSeenText } from "../ui/theme";

const dayLabel = (ms) => {
  const date = new Date(ms);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === new Date(Date.now() - 864e5).toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
};
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

export default function ChatScreen({ conversationId, onBack, onCall }) {
  const { services } = useApp();
  const version = useClientEvents(["messages", "contacts"]);
  useClientEvents(["status"]);
  const [text, setText] = useState("");
  const [error, setError] = useState(null);
  const contact = services?.repo.contactByConversation(conversationId)
    || services?.repo.conversations().find((row) => row.contact.conversation_id === conversationId)?.contact;
  // Typing should not reload and regroup the message history from SQLite.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const messages = useMemo(() => services?.repo.messages(conversationId, 300) || [], [services, conversationId, version]);
  const newest = messages[messages.length - 1]?.id;

  // Newest first for the inverted list, with a day label after each day's last message.
  const items = useMemo(() => {
    const out = [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      out.push({ type: "message", ...messages[i] });
      const day = new Date(messages[i].created_at).toDateString();
      const before = i > 0 ? new Date(messages[i - 1].created_at).toDateString() : null;
      if (day !== before) out.push({ type: "day", id: `day-${day}`, label: dayLabel(messages[i].created_at) });
    }
    return out;
  }, [messages]);

  // Reading happens while this chat is on screen and the app is in front.
  useEffect(() => {
    setOpenConversation(conversationId);
    const read = () => {
      if (AppState.currentState !== "active") return;
      services?.client.markRead(conversationId);
      incomingCall.cancelMessageNotification(conversationId);
    };
    read();
    const sub = AppState.addEventListener("change", read);
    return () => {
      sub.remove();
      setOpenConversation(null);
    };
  }, [conversationId, services, newest]);

  const send = () => {
    const body = text.trim();
    if (!body || !contact || contact.removed) return;
    try {
      services.client.sendText(conversationId, body);
      sounds.sent();
      setText("");
      setError(null);
      Haptics.selectionAsync().catch(() => {});
    } catch (e) {
      setError(e.message);
    }
  };

  const status = contact?.removed ? "Not a contact any more" : lastSeenText(contact);

  return (
    <SafeAreaView edges={["top", "bottom"]} style={{ flex: 1, backgroundColor: colors.ground }}>
      <View style={styles.header}>
        <IconButton name="back" label="Back" onPress={onBack} />
        <Avatar name={contact?.username || "?"} size={40} />
        <View style={{ flex: 1, marginLeft: 8 }}>
          <T weight="bold" style={{ fontSize: 16 }} numberOfLines={1}>{contact?.username || "Chat"}</T>
          {status ? <T style={{ fontSize: 13, color: contact?.online ? colors.online : colors.muted }} numberOfLines={1}>{status}</T> : null}
        </View>
        <IconButton name="video" label="Video call" onPress={() => onCall?.("video")} disabled={!onCall || contact?.removed} />
        <IconButton name="phone" label="Voice call" onPress={() => onCall?.("audio")} disabled={!onCall || contact?.removed} />
        <ConnectionDot status={services?.client.status} />
      </View>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <FlatList
          inverted
          data={items}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.list}
          ListFooterComponent={
            <View style={styles.note}>
              <Icon name="lock" size={14} color={colors.muted} />
              <T style={{ fontSize: 12.5, color: colors.muted, flexShrink: 1, textAlign: "center" }}>Encrypted. Stored only on your two phones.</T>
            </View>
          }
          renderItem={({ item }) => {
            if (item.type === "day") return <T style={styles.day}>{item.label}</T>;
            if (item.status === "call") {
              return (
                <View style={styles.callLog}>
                  <Icon name={item.body?.startsWith("Video") || item.body?.includes("video") ? "video" : "phone"} size={15} color={item.body?.startsWith("Missed") ? colors.danger : colors.muted} />
                  <T style={{ fontSize: 13, color: item.body?.startsWith("Missed") ? colors.danger : colors.muted }}>{item.body} · {clock(item.created_at)}</T>
                </View>
              );
            }
            const mine = item.mine;
            const broken = item.status === "undecryptable";
            return (
              <View style={[styles.bubble, mine ? styles.mine : styles.theirs]}>
                <T style={[styles.body, { color: mine ? "#FFFFFF" : broken ? colors.muted : colors.ink, fontStyle: broken ? "italic" : "normal" }]} selectable>
                  {broken ? "This message couldn't be opened." : item.body}
                </T>
                <View style={styles.meta}>
                  <T style={{ fontSize: 11, color: mine ? colors.outMeta : colors.muted }}>{clock(item.created_at)}</T>
                  {mine ? <Ticks status={item.status} color={colors.outMeta} readColor="#FFFFFF" /> : null}
                </View>
              </View>
            );
          }}
        />
        {error ? <T style={styles.error}>{error}</T> : null}
        <View style={styles.composer}>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={contact?.removed ? "You can't message this person" : "Message"}
            placeholderTextColor={colors.faint}
            editable={!!contact && !contact.removed}
            multiline
            maxLength={MAX_MESSAGE_CHARS}
            accessibilityLabel="Message"
            style={styles.input}
          />
          <Pressable onPress={send} disabled={!text.trim()} accessibilityRole="button" accessibilityLabel="Send"
            style={[styles.send, !text.trim() && { opacity: 0.5 }]}>
            <Icon name="send" color="#FFFFFF" strokeWidth={2} />
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.line },
  list: { paddingHorizontal: 14, paddingVertical: 12, gap: 6 },
  note: { alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, maxWidth: 300, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16, backgroundColor: colors.field, marginBottom: 8 },
  day: { alignSelf: "center", fontSize: 12, color: colors.muted, backgroundColor: colors.field, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, overflow: "hidden", marginVertical: 6 },
  bubble: { maxWidth: "80%", paddingHorizontal: 13, paddingTop: 9, paddingBottom: 7, borderRadius: 20, gap: 2 },
  mine: { alignSelf: "flex-end", backgroundColor: colors.accent, borderBottomRightRadius: 6 },
  theirs: { alignSelf: "flex-start", backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderBottomLeftRadius: 6 },
  body: { fontSize: 15.5, lineHeight: 21 },
  meta: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-end" },
  error: { color: colors.danger, fontSize: 13, paddingHorizontal: 20, paddingBottom: 4 },
  callLog: { alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: colors.field, marginVertical: 4 },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: 8, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 10, borderTopWidth: 1, borderTopColor: colors.line },
  input: { flex: 1, minHeight: 48, maxHeight: 140, borderRadius: 24, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.field, paddingHorizontal: 18, paddingTop: 13, paddingBottom: 13, fontSize: 16, fontFamily: fonts.regular, color: colors.ink },
  send: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
});
