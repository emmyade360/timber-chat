import * as Notifications from "expo-notifications";
import { useEffect, useRef, useState } from "react";
import { AppState, BackHandler, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useApp, useCall, useClientEvents } from "../app/AppContext";
import { conversationFrom } from "../services/push";
import { T } from "../ui/components";
import Icon from "../ui/Icon";
import { colors } from "../ui/theme";
import CallScreen from "./CallScreen";
import ChatScreen from "./ChatScreen";
import ChatsScreen from "./ChatsScreen";
import PeopleScreen from "./PeopleScreen";
import PhraseScreen from "./PhraseScreen";
import SettingsScreen from "./SettingsScreen";
import WakeOverlay, { hasInternet } from "./WakeOverlay";

/** How long a lost connection may last before checking whether the server is asleep. */
const SLEEP_CHECK_MS = 3500;

const TABS = [
  { key: "chats", label: "Chats", icon: "chats" },
  { key: "people", label: "People", icon: "people" },
  { key: "settings", label: "Settings", icon: "gear" },
];

export default function MainNavigator() {
  const { services } = useApp();
  const [stack, setStack] = useState([{ name: "tabs" }]);
  const [tab, setTab] = useState("chats");
  const stackRef = useRef(stack);
  stackRef.current = stack;
  const insets = useSafeAreaInsets();
  useClientEvents(["requests"]);
  const requestCount = services?.client.requests.received.length || 0;
  const handled = useRef(null);
  const [waking, setWaking] = useState(false);
  const checking = useRef(null);
  const response = Notifications.useLastNotificationResponse();

  const push = (screen) => setStack((current) => [...current, screen]);
  const pop = () => setStack((current) => (current.length > 1 ? current.slice(0, -1) : current));
  const openChat = (conversationId) => setStack([{ name: "tabs" }, { name: "chat", conversationId }]);

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (services?.calls.current) return true; // use the call screen's buttons
      if (stackRef.current.length > 1) {
        pop();
        return true;
      }
      if (tab !== "chats") {
        setTab("chats");
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [tab, services]);

  // Back to the foreground: reconnect straight away instead of waiting for the
  // backoff. If the connection still isn't back a few seconds later and the phone
  // does have internet, the server is asleep: show the night sky while it wakes.
  useEffect(() => {
    if (!services) return undefined;
    const { client, api, calls } = services;
    const check = () => {
      clearTimeout(checking.current);
      checking.current = setTimeout(async () => {
        if (client.status === "online" || calls.current || AppState.currentState !== "active") return;
        if (await api.health(4000)) {
          client.wake(); // a blip, not a sleeping server
        } else if (await hasInternet()) {
          setWaking(true);
        }
      }, SLEEP_CHECK_MS);
    };
    const appSub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        client.wake();
        check();
      }
    });
    const stop = client.subscribe((type, status) => {
      if (type === "status" && status === "offline") check();
    });
    return () => {
      appSub.remove();
      stop();
      clearTimeout(checking.current);
    };
  }, [services]);

  // A tapped message notification opens its chat.
  useEffect(() => {
    if (!response) return;
    const id = response.notification.request.identifier;
    if (handled.current === id) return;
    handled.current = id;
    const conversation = conversationFrom(response);
    if (conversation) openChat(conversation);
    else if (response.notification.request.content.data?.type?.startsWith("friend")) setTab("people");
  }, [response]);

  const call = useCall();
  const startCall = (conversationId, media) => services.calls.start(conversationId, media).catch(() => {});
  const top = stack[stack.length - 1];
  const callLayer = call ? <CallScreen call={call} />
    : waking ? <WakeOverlay api={services.api} client={services.client} onClose={() => setWaking(false)} /> : null;
  if (top.name === "chat") {
    return (
      <View style={{ flex: 1 }}>
        <ChatScreen conversationId={top.conversationId} onBack={pop} onCall={(media) => startCall(top.conversationId, media)} />
        {callLayer}
      </View>
    );
  }
  if (top.name === "phrase") {
    return (
      <View style={{ flex: 1 }}>
        <PhraseScreen onBack={pop} />
        {callLayer}
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.ground }}>
      <View style={{ flex: 1 }}>
        {tab === "chats" ? <ChatsScreen onOpen={openChat} onFindPeople={() => setTab("people")} onSettings={() => setTab("settings")} requestCount={requestCount} /> : null}
        {tab === "people" ? <PeopleScreen onOpen={openChat} /> : null}
        {tab === "settings" ? <SettingsScreen onPhrase={() => push({ name: "phrase" })} /> : null}
      </View>
      <View style={[styles.nav, { paddingBottom: Math.max(insets.bottom, 10) }]} accessibilityRole="tablist">
        {TABS.map((item) => {
          const on = item.key === tab;
          const badge = item.key === "people" && requestCount > 0;
          return (
            <Pressable key={item.key} onPress={() => setTab(item.key)} style={styles.tab} accessibilityRole="tab"
              accessibilityState={{ selected: on }} accessibilityLabel={badge ? `${item.label}, ${requestCount} requests` : item.label}>
              <View>
                <Icon name={item.icon} color={on ? colors.accent : colors.muted} />
                {badge ? <View style={styles.badge}><T weight="bold" style={{ color: "#FFFFFF", fontSize: 11 }}>{requestCount}</T></View> : null}
              </View>
              <T weight={on ? "bold" : "medium"} style={{ fontSize: 12, color: on ? colors.accent : colors.muted }}>{item.label}</T>
            </Pressable>
          );
        })}
      </View>
      {callLayer}
    </View>
  );
}

const styles = StyleSheet.create({
  nav: { flexDirection: "row", borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.ground, paddingTop: 8 },
  tab: { flex: 1, alignItems: "center", gap: 4, minHeight: 48, justifyContent: "center" },
  badge: { position: "absolute", top: -6, right: -12, minWidth: 18, height: 18, borderRadius: 9, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 },
});
