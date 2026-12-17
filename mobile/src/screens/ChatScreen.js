import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, FlatList, Pressable, StyleSheet, TextInput, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { SafeAreaView } from "react-native-safe-area-context";
import { useApp, useClientEvents } from "../app/AppContext";
import { MAX_MESSAGE_CHARS, TIMER_CHOICES } from "../core/chat.js";
import { incomingCall } from "../../modules/incoming-call";
import { setOpenConversation } from "../services/push";
import { sounds } from "../services/sounds";
import { Avatar, ConnectionDot, IconButton, T } from "../ui/components";
import Icon, { Ticks } from "../ui/Icon";
import Sheet, { SheetRow } from "../ui/Sheet";
import { colors, fonts, lastSeenText } from "../ui/theme";

const dayLabel = (ms) => {
  const date = new Date(ms);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === new Date(Date.now() - 864e5).toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
};
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

const QUICK = ["👍", "❤️", "😂", "🙏", "😮", "😢"];

// Copying needs a native module, so a build without it simply has no Copy.
let clipboard = null;
try {
  clipboard = require("expo-clipboard");
} catch {
  clipboard = null;
}

export const timerLabel = (seconds) => {
  if (!seconds) return "Off";
  if (seconds >= 86400 * 90) return "90 days";
  if (seconds >= 86400 * 7) return "7 days";
  return "24 hours";
};

/** The bar above the composer while replying to, or editing, a message. */
function ComposerBar({ icon, title, body, onClose }) {
  return (
    <View style={styles.composerBar}>
      <View style={styles.composerBarLine} />
      <Icon name={icon} size={16} color={colors.accent} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <T weight="semibold" style={{ fontSize: 13, color: colors.accent }} numberOfLines={1}>{title}</T>
        <T style={{ fontSize: 13, color: colors.muted }} numberOfLines={1}>{body}</T>
      </View>
      <IconButton name="close" label="Cancel" onPress={onClose} color={colors.muted} />
    </View>
  );
}

/** The quoted message shown inside a bubble. */
function Quote({ message, mine, name }) {
  return (
    <View style={[styles.quote, mine ? styles.quoteMine : styles.quoteTheirs]}>
      <T weight="semibold" style={{ fontSize: 12.5, color: mine ? "#FFFFFF" : colors.accent }} numberOfLines={1}>{name}</T>
      <T style={{ fontSize: 13, color: mine ? colors.outMeta : colors.muted }} numberOfLines={2}>{message.reply_body || "Message"}</T>
    </View>
  );
}

export default function ChatScreen({ conversationId, onBack, onCall, onGroup }) {
  const { services } = useApp();
  const version = useClientEvents(["messages", "contacts", "groups"]);
  useClientEvents(["status"]);
  const [text, setText] = useState("");
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null); // the long-pressed message
  const [replyTo, setReplyTo] = useState(null);
  const [editing, setEditing] = useState(null);
  const [once, setOnce] = useState(false);
  const [timerOpen, setTimerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const input = useRef(null);
  const group = services?.repo.group(conversationId);
  const contact = group ? null : services?.repo.contactByConversation(conversationId)
    || services?.repo.conversations().find((row) => row.contact?.conversation_id === conversationId)?.contact;
  // Typing should not reload and regroup the message history from SQLite.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const messages = useMemo(() => services?.repo.messages(conversationId, 300) || [], [services, conversationId, version]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reactions = useMemo(() => services?.repo.reactions(conversationId) || {}, [services, conversationId, version]);
  const newest = messages[messages.length - 1]?.id;
  const timer = services?.client.timerFor(conversationId) || 0;
  const myId = services?.identity.userId;
  const theirName = contact?.username || "Them";
  // In a group, each message carries its sender's name above it.
  const nameOf = (id) => (id === myId ? "You" : group?.members.find((m) => m.id === id)?.username || "Someone");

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
      if (editing) {
        services.client.editMessage(conversationId, editing, body);
        setEditing(null);
      } else {
        services.client.sendText(conversationId, body, { replyTo, once });
        sounds.sent();
        setReplyTo(null);
        setOnce(false);
      }
      setText("");
      setError(null);
      Haptics.selectionAsync().catch(() => {});
    } catch (e) {
      setError(e.message);
    }
  };

  const openActions = useCallback((message) => {
    if (message.kind === "system" || message.status === "call") return;
    Haptics.selectionAsync().catch(() => {});
    setSelected(message);
  }, []);

  const act = (run) => {
    setSelected(null);
    run();
  };

  const react = (emoji) => {
    const mine = (reactions[selected.client_id] || []).find((r) => r.sender_id === myId);
    act(() => services.client.react(conversationId, selected, mine?.emoji === emoji ? null : emoji));
  };

  const confirmDelete = (message) => {
    const forEveryone = services.client.canDeleteForEveryone(message);
    Alert.alert(
      "Delete message?",
      forEveryone ? "You can delete it for everyone, or just remove it from this phone." : "This removes it from this phone only.",
      [
        { text: "Cancel", style: "cancel" },
        ...(forEveryone ? [{ text: "Delete for everyone", style: "destructive", onPress: () => services.client.deleteForEveryone(conversationId, message) }] : []),
        { text: "Delete for me", style: "destructive", onPress: () => services.client.deleteForMe(conversationId, message) },
      ],
    );
  };

  const status = group
    ? `${group.members.length} ${group.members.length === 1 ? "member" : "members"}`
    : contact?.removed ? "Not a contact any more" : lastSeenText(contact);
  const canSend = group ? true : !!contact && !contact.removed;
  const title = group ? group.name : contact?.username || "Chat";
  const selectedMine = (reactions[selected?.client_id] || []).find((r) => r.sender_id === myId)?.emoji;

  return (
    <SafeAreaView edges={["top", "bottom"]} style={{ flex: 1, backgroundColor: colors.ground }}>
      <View style={styles.header}>
        <IconButton name="back" label="Back" onPress={onBack} />
        <Pressable onPress={group ? onGroup : undefined} disabled={!group} accessibilityRole={group ? "button" : "text"}
          accessibilityLabel={group ? `${title}, group details` : title} style={styles.headerName}>
          <Avatar name={title} size={40} />
          <View style={{ flex: 1, marginLeft: 8 }}>
            <T weight="bold" style={{ fontSize: 16 }} numberOfLines={1}>{title}</T>
            {status ? <T style={{ fontSize: 13, color: contact?.online ? colors.online : colors.muted }} numberOfLines={1}>{status}</T> : null}
          </View>
        </Pressable>
        {group ? (
          <IconButton name="people" label="Group details" onPress={onGroup} />
        ) : (
          <>
            <IconButton name="video" label="Video call" onPress={() => onCall?.("video")} disabled={!onCall || contact?.removed} />
            <IconButton name="phone" label="Voice call" onPress={() => onCall?.("audio")} disabled={!onCall || contact?.removed} />
          </>
        )}
        <IconButton name="gear" label="Chat options" onPress={() => setMenuOpen(true)} />
        <ConnectionDot status={services?.client.status} />
      </View>
      {timer ? (
        <View style={styles.timerStrip}>
          <Icon name="timer" size={14} color={colors.muted} />
          <T style={{ fontSize: 12.5, color: colors.muted }}>Messages disappear after {timerLabel(timer).toLowerCase()}</T>
        </View>
      ) : null}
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
            if (item.kind === "system") {
              const seconds = Number(String(item.body).split(":")[1] || 0);
              return (
                <View style={styles.callLog}>
                  <Icon name="timer" size={15} color={colors.muted} />
                  <T style={{ fontSize: 13, color: colors.muted }}>
                    {item.mine ? "You" : theirName} {seconds ? `set messages to disappear after ${timerLabel(seconds).toLowerCase()}` : "turned off disappearing messages"}
                  </T>
                </View>
              );
            }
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
            const emojis = reactions[item.client_id] || [];
            const openOnce = () => {
              if (!item.once || item.opened || mine) return;
              services.client.markOpened(conversationId, item);
              Alert.alert("View once", item.body || "", [{ text: "Done" }]);
            };
            return (
              <View style={[styles.bubbleWrap, mine ? { alignSelf: "flex-end" } : { alignSelf: "flex-start" }]}>
                <Pressable onLongPress={() => openActions(item)} delayLongPress={250} onPress={item.once && !item.opened && !mine ? openOnce : undefined}
                  accessibilityRole={item.once && !item.opened && !mine ? "button" : "text"}
                  accessibilityLabel={item.once && !item.opened && !mine ? "View once message, tap to open" : undefined}
                  style={[styles.bubble, mine ? styles.mine : styles.theirs, emojis.length > 0 && styles.bubbleReacted]}>
                  {item.forwarded ? (
                    <View style={styles.tag}>
                      <Icon name="forward" size={12} color={mine ? colors.outMeta : colors.muted} />
                      <T style={{ fontSize: 12, fontStyle: "italic", color: mine ? colors.outMeta : colors.muted }}>Forwarded</T>
                    </View>
                  ) : null}
                  {group && !mine ? <T weight="semibold" style={styles.sender} numberOfLines={1}>{nameOf(item.sender_id)}</T> : null}
                  {item.reply_to ? <Quote message={item} mine={mine} name={group ? nameOf(item.reply_from) : item.reply_from === myId ? "You" : theirName} /> : null}
                  {item.deleted ? (
                    <T style={[styles.body, styles.gone, { color: mine ? colors.outMeta : colors.muted }]}>This message was deleted</T>
                  ) : item.once ? (
                    <View style={styles.onceRow}>
                      <Icon name="eye" size={15} color={mine ? colors.outMeta : colors.accent} />
                      <T style={[styles.body, { color: mine ? colors.outMeta : colors.accent, fontStyle: "italic" }]}>
                        {mine ? (item.opened ? "Opened" : "View once") : item.opened ? "Opened" : "View once · tap to open"}
                      </T>
                    </View>
                  ) : (
                    <T style={[styles.body, { color: mine ? "#FFFFFF" : broken ? colors.muted : colors.ink, fontStyle: broken ? "italic" : "normal" }]} selectable>
                      {broken ? "This message couldn't be opened." : item.body}
                    </T>
                  )}
                  <View style={styles.meta}>
                    {item.edited && !item.deleted ? <T style={{ fontSize: 11, color: mine ? colors.outMeta : colors.muted }}>edited</T> : null}
                    {item.starred ? <Icon name="star" size={11} color={mine ? colors.outMeta : colors.muted} /> : null}
                    <T style={{ fontSize: 11, color: mine ? colors.outMeta : colors.muted }}>{clock(item.created_at)}</T>
                    {mine && !group ? <Ticks status={item.status} color={colors.outMeta} readColor="#FFFFFF" /> : null}
                    {mine && group ? <Ticks status={item.status === "read" ? "sent" : item.status} color={colors.outMeta} readColor={colors.outMeta} /> : null}
                  </View>
                </Pressable>
                {emojis.length ? (
                  <Pressable onPress={() => openActions(item)} style={styles.reactions} hitSlop={6}
                    accessibilityRole="button" accessibilityLabel={`Reacted ${emojis.map((r) => r.emoji).join(" ")}. Tap to change`}>
                    {[...new Set(emojis.map((r) => r.emoji))].map((emoji) => <T key={emoji} style={styles.reactionEmoji}>{emoji}</T>)}
                    {emojis.length > 1 ? <T style={styles.reactionCount}>{emojis.length}</T> : null}
                  </Pressable>
                ) : null}
              </View>
            );
          }}
        />
        {error ? <T style={styles.error}>{error}</T> : null}
        {editing ? <ComposerBar icon="edit" title="Editing" body={editing.body || ""} onClose={() => { setEditing(null); setText(""); }} /> : null}
        {replyTo && !editing ? (
          <ComposerBar icon="reply" title={`Replying to ${replyTo.mine ? "yourself" : group ? nameOf(replyTo.sender_id) : theirName}`}
            body={replyTo.once ? "View once message" : replyTo.body || ""} onClose={() => setReplyTo(null)} />
        ) : null}
        <View style={styles.composer}>
          {!editing ? (
            <Pressable onPress={() => setOnce(!once)} accessibilityRole="switch" accessibilityState={{ checked: once }}
              accessibilityLabel="View once" style={[styles.once, once && styles.onceOn]}>
              <Icon name="eye" size={20} color={once ? colors.onAccent : colors.muted} />
            </Pressable>
          ) : null}
          <TextInput
            ref={input}
            value={text}
            onChangeText={setText}
            placeholder={contact?.removed ? "You can't message this person" : once ? "View once message" : "Message"}
            placeholderTextColor={colors.faint}
            editable={canSend}
            multiline
            maxLength={MAX_MESSAGE_CHARS}
            accessibilityLabel="Message"
            style={styles.input}
          />
          <Pressable onPress={send} disabled={!text.trim()} accessibilityRole="button" accessibilityLabel={editing ? "Save" : "Send"}
            style={[styles.send, !text.trim() && { opacity: 0.5 }]}>
            <Icon name={editing ? "check" : "send"} color="#FFFFFF" strokeWidth={2} />
          </Pressable>
        </View>
      </KeyboardAvoidingView>

      <Sheet visible={!!selected} onClose={() => setSelected(null)} title={selected?.deleted ? "Deleted message" : selected?.once ? "View once message" : selected?.body}>
        {selected && !selected.deleted ? (
          <View style={styles.quick}>
            {QUICK.map((emoji) => (
              <Pressable key={emoji} onPress={() => react(emoji)} accessibilityRole="button" accessibilityLabel={`React ${emoji}`}
                style={[styles.quickItem, selectedMine === emoji && styles.quickOn]}>
                <T style={{ fontSize: 24 }}>{emoji}</T>
              </Pressable>
            ))}
          </View>
        ) : null}
        {selected && !selected.deleted && canSend ? (
          <SheetRow Icon={Icon} icon="reply" label="Reply" onPress={() => act(() => { setReplyTo(selected); setEditing(null); input.current?.focus(); })} />
        ) : null}
        {selected && !selected.deleted && !selected.once && selected.body ? (
          <>
            {clipboard ? <SheetRow Icon={Icon} icon="copy" label="Copy" onPress={() => act(() => clipboard.setStringAsync(selected.body).catch(() => {}))} /> : null}
            <SheetRow Icon={Icon} icon="forward" label="Forward" onPress={() => act(() => {
              const others = [
                ...services.repo.contacts().filter((c) => !c.removed && c.conversation_id !== conversationId).map((c) => ({ id: c.conversation_id, name: c.username })),
                ...services.repo.groups().filter((g) => g.id !== conversationId).map((g) => ({ id: g.id, name: g.name })),
              ];
              if (!others.length) {
                Alert.alert("No one to forward to", "Add another contact first.");
                return;
              }
              Alert.alert("Forward to", "Choose a contact", [
                { text: "Cancel", style: "cancel" },
                ...others.slice(0, 3).map((c) => ({ text: c.name, onPress: () => services.client.forward(selected, [c.id]) })),
              ]);
            })} />
            <SheetRow Icon={Icon} icon="star" label={selected.starred ? "Unstar" : "Star"} onPress={() => act(() => services.client.setStarred(conversationId, selected, !selected.starred))} />
          </>
        ) : null}
        {selected && services?.client.canEdit(selected) ? (
          <SheetRow Icon={Icon} icon="edit" label="Edit" note="within 15 minutes" onPress={() => act(() => { setEditing(selected); setReplyTo(null); setText(selected.body || ""); input.current?.focus(); })} />
        ) : null}
        {selected && !selected.deleted ? <SheetRow Icon={Icon} icon="trash" label="Delete" danger onPress={() => act(() => confirmDelete(selected))} /> : null}
        {selected?.deleted ? <SheetRow Icon={Icon} icon="trash" label="Remove from this phone" danger onPress={() => act(() => services.client.deleteForMe(conversationId, selected))} /> : null}
      </Sheet>

      <Sheet visible={menuOpen} onClose={() => setMenuOpen(false)}>
        <SheetRow Icon={Icon} icon="timer" label="Disappearing messages" note={timerLabel(timer)} onPress={() => { setMenuOpen(false); setTimerOpen(true); }} />
      </Sheet>

      <Sheet visible={timerOpen} onClose={() => setTimerOpen(false)} title="New messages in this chat disappear from both phones after:">
        {TIMER_CHOICES.map((seconds) => (
          <SheetRow key={seconds} Icon={Icon} icon={timer === seconds ? "check" : "timer"} label={timerLabel(seconds)}
            onPress={() => { setTimerOpen(false); services.client.setTimer(conversationId, seconds); }} />
        ))}
      </Sheet>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 2, paddingHorizontal: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.line },
  headerName: { flexDirection: "row", alignItems: "center", flex: 1, minWidth: 0 },
  sender: { fontSize: 12.5, color: colors.accent, marginBottom: 1 },
  timerStrip: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 7, backgroundColor: colors.field },
  list: { paddingHorizontal: 14, paddingVertical: 12, gap: 6 },
  note: { alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, maxWidth: 300, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16, backgroundColor: colors.field, marginBottom: 8 },
  day: { alignSelf: "center", fontSize: 12, color: colors.muted, backgroundColor: colors.field, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, overflow: "hidden", marginVertical: 6 },
  bubbleWrap: { maxWidth: "82%" },
  bubble: { paddingHorizontal: 13, paddingTop: 9, paddingBottom: 7, borderRadius: 20, gap: 2 },
  mine: { backgroundColor: colors.accent, borderBottomRightRadius: 6 },
  theirs: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderBottomLeftRadius: 6 },
  body: { fontSize: 15.5, lineHeight: 21 },
  gone: { fontStyle: "italic" },
  onceRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  tag: { flexDirection: "row", alignItems: "center", gap: 4 },
  quote: { borderLeftWidth: 3, paddingLeft: 8, paddingVertical: 3, marginBottom: 3, borderRadius: 4, gap: 1 },
  quoteMine: { borderLeftColor: "#FFFFFF", backgroundColor: "rgba(255,255,255,0.12)" },
  quoteTheirs: { borderLeftColor: colors.accent, backgroundColor: colors.accentSoft },
  bubbleReacted: { paddingBottom: 16 },
  reactions: {
    alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 1,
    marginTop: -13, marginLeft: 10, paddingHorizontal: 5, paddingVertical: 1.5,
    borderRadius: 999, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, elevation: 2,
  },
  reactionEmoji: { fontSize: 11.5, lineHeight: 15 },
  reactionCount: { fontSize: 10.5, lineHeight: 15, color: colors.muted, marginLeft: 1 },
  meta: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-end" },
  error: { color: colors.danger, fontSize: 13, paddingHorizontal: 20, paddingBottom: 4 },
  callLog: { alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: colors.field, marginVertical: 4, maxWidth: "90%" },
  composerBar: { flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 14, paddingRight: 4, paddingVertical: 6, backgroundColor: colors.field },
  composerBarLine: { width: 3, alignSelf: "stretch", borderRadius: 2, backgroundColor: colors.accent },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: 8, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 10, borderTopWidth: 1, borderTopColor: colors.line },
  once: { width: 44, height: 48, alignItems: "center", justifyContent: "center", borderRadius: 22 },
  onceOn: { backgroundColor: colors.accent },
  input: { flex: 1, minHeight: 48, maxHeight: 140, borderRadius: 24, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.field, paddingHorizontal: 18, paddingTop: 13, paddingBottom: 13, fontSize: 16, fontFamily: fonts.regular, color: colors.ink },
  send: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
  quick: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 10, paddingVertical: 6 },
  quickItem: { width: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center" },
  quickOn: { backgroundColor: colors.accentSoft },
});
