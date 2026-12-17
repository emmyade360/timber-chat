import * as Notifications from "expo-notifications";
import { useEffect, useRef, useState } from "react";
import * as Linking from "expo-linking";
import Constants from "expo-constants";
import { Alert, AppState, BackHandler, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { incomingCall } from "../../modules/incoming-call";
import { useApp, useCall, useClientEvents } from "../app/AppContext";
import { useAppLock } from "../services/appLock";
import { inviteCodeFrom } from "../services/links";
import { checkForUpdate } from "../services/updates";
import { conversationFrom } from "../services/push";
import { MotionView, T } from "../ui/components";
import Icon from "../ui/Icon";
import { colors } from "../ui/theme";
import CallScreen from "./CallScreen";
import ChatScreen from "./ChatScreen";
import ChatsScreen from "./ChatsScreen";
import ExploreScreen from "./ExploreScreen";
import LockScreen from "./LockScreen";
import PeopleScreen from "./PeopleScreen";
import GroupScreen from "./GroupScreen";
import JoinGroupScreen from "./JoinGroupScreen";
import NewGroupScreen from "./NewGroupScreen";
import SearchScreen from "./SearchScreen";
import PhraseScreen from "./PhraseScreen";
import ProfileScreen from "./ProfileScreen";
import SettingsPage from "./SettingsPages";

const TABS = [
  { key: "chats", label: "Chats", icon: "chats" },
  { key: "explore", label: "Explore", icon: "compass" },
  { key: "profile", label: "Profile", icon: "user" },
];

export default function MainNavigator() {
  const { services } = useApp();
  const [stack, setStack] = useState([{ name: "tabs" }]);
  const [tab, setTab] = useState("chats");
  // The id of the call tucked into the floating mini window, if any.
  const [minimizedId, setMinimizedId] = useState(null);
  const [minimizeSignal, setMinimizeSignal] = useState(0);
  const [update, setUpdate] = useState(null);
  const insets = useSafeAreaInsets();
  const lock = useAppLock();
  const showLock = !lock.ready || lock.locked;
  useClientEvents(["requests"]);
  const requestCount = services?.client.requests.received.length || 0;
  const handled = useRef(null);
  const installedVersion = Constants.expoConfig?.version || "0.0.0";

  useEffect(() => {
    let active = true;
    const check = () => checkForUpdate(installedVersion).then((found) => {
      if (active && found) setUpdate(found);
    });
    check();
    const sub = AppState.addEventListener("change", (state) => { if (state === "active") check(); });
    return () => { active = false; sub.remove(); };
  }, [installedVersion]);

  const push = (screen) => setStack((current) => [...current, screen]);
  const pop = () => setStack((current) => (current.length > 1 ? current.slice(0, -1) : current));
  const openChat = (conversationId) => setStack([{ name: "tabs" }, { name: "chat", conversationId }]);
  const openPeople = () => setStack([{ name: "tabs" }, { name: "people" }]);
  const openInvite = (code) => setStack([{ name: "tabs" }, { name: "joinGroup", code }]);

  // A tapped invite link: timbachat://join/<code> or the site's /join/<code>.
  useEffect(() => {
    let active = true;
    const handle = (url) => {
      const code = inviteCodeFrom(url || "");
      if (code && active) openInvite(code);
    };
    Linking.getInitialURL().then(handle).catch(() => {});
    const sub = Linking.addEventListener("url", (event) => handle(event.url));
    return () => { active = false; sub.remove(); };
  }, []);

  // A tapped chat notification (drawn natively) opens that chat; a contact
  // request notification opens People.
  useEffect(() => {
    const open = () => {
      const target = incomingCall.takeOpenConversation();
      if (!target) return;
      if (target === "people") openPeople();
      else if (target === "chats") { setStack([{ name: "tabs" }]); setTab("chats"); }
      else openChat(target);
    };
    open();
    const sub = incomingCall.addOpenConversationListener(open);
    return () => sub.remove();
  }, []);

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      const current = services?.calls.current;
      if (showLock && !(current && current.id !== minimizedId)) return false; // leave the app; nothing behind the lock moves
      if (current && current.id !== minimizedId) {
        // Back tucks a live call away; a ringing call needs Accept or Decline.
        if (current.state !== "ringing" || current.direction === "outgoing") setMinimizeSignal((n) => n + 1);
        return true;
      }
      if (stack.length > 1) {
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
  }, [tab, services, stack.length, minimizedId, showLock]);

  // Disappearing messages go on time even while the app simply sits open.
  useEffect(() => {
    if (!services) return undefined;
    services.client.sweepExpired();
    const timer = setInterval(() => services.client.sweepExpired(), 60 * 1000);
    const sub = AppState.addEventListener("change", (state) => { if (state === "active") services.client.sweepExpired(); });
    return () => { clearInterval(timer); sub.remove(); };
  }, [services]);

  // Reconnect without covering cached chats or making a separate health request.
  useEffect(() => {
    if (!services) return undefined;
    const appSub = AppState.addEventListener("change", (state) => {
      if (state === "active") services.client.wake();
    });
    return () => appSub.remove();
  }, [services]);

  // A tapped message notification opens its chat.
  useEffect(() => {
    let active = true;
    const handle = (response) => {
      if (!active || !response) return;
      const id = response.notification.request.identifier;
      if (handled.current === id) return;
      handled.current = id;
      const conversation = conversationFrom(response);
      if (conversation) openChat(conversation);
      else if (response.notification.request.content.data?.type?.startsWith("friend")) openPeople();
    };
    const sub = Notifications.addNotificationResponseReceivedListener(handle);
    Notifications.getLastNotificationResponseAsync().then(handle).catch(() => {});
    return () => { active = false; sub.remove(); };
  }, []);

  const call = useCall();
  const startCall = (conversationId, media) => services.calls.start(conversationId, media).catch((error) => {
    Alert.alert("Couldn't start call", error?.message || "Check your connection and try again.");
  });
  const top = stack[stack.length - 1];
  // Rendered once, above every screen, so it survives navigation while minimised.
  // A new call always opens full screen.
  const callLayer = call ? (
    <View style={[StyleSheet.absoluteFill, styles.callLayer]} pointerEvents="box-none" collapsable={false}>
      <CallScreen call={call} minimized={call.id === minimizedId} onMinimize={() => setMinimizedId(call.id)} onExpand={() => setMinimizedId(null)} minimizeSignal={minimizeSignal} />
    </View>
  ) : null;
  let screen = null;
  if (top.name === "chat") {
    screen = (
      <MotionView key={`chat-${top.conversationId}`}>
        <ChatScreen conversationId={top.conversationId} onBack={pop} onCall={(media) => startCall(top.conversationId, media)}
          onGroup={() => push({ name: "group", groupId: top.conversationId })} />
      </MotionView>
    );
  }
  if (top.name === "phrase") screen = <MotionView key="phrase"><PhraseScreen onBack={pop} /></MotionView>;
  if (top.name === "newGroup") screen = <MotionView key="newGroup"><NewGroupScreen onBack={pop} onCreated={openChat} /></MotionView>;
  if (top.name === "joinGroup") {
    screen = <MotionView key="joinGroup"><JoinGroupScreen onBack={pop} code={top.code} onJoined={openChat} /></MotionView>;
  }
  if (top.name === "group") {
    screen = (
      <MotionView key={`group-${top.groupId}`}>
        <GroupScreen groupId={top.groupId} onBack={pop} onLeft={() => setStack([{ name: "tabs" }])} />
      </MotionView>
    );
  }
  if (top.name === "people") screen = <MotionView key="people"><PeopleScreen onOpen={openChat} onBack={pop} /></MotionView>;
  if (top.name === "search" || top.name === "starred") {
    screen = (
      <MotionView key={top.name}>
        <SearchScreen onBack={pop} starredOnly={top.name === "starred"}
          onOpen={(conversationId) => setStack([{ name: "tabs" }, { name: "chat", conversationId }])} />
      </MotionView>
    );
  }
  if (top.name === "page") {
    screen = (
      <MotionView key={`page-${top.page}`}>
        <SettingsPage page={top.page} onBack={pop} onPhrase={() => push({ name: "phrase" })}
          onExplore={() => { setStack([{ name: "tabs" }]); setTab("explore"); }}
          onBlocked={() => push({ name: "page", page: "blocked" })} />
      </MotionView>
    );
  }
  const tabs = screen ? null : (
    <View key="tabs" style={{ flex: 1 }}>
      <MotionView key={tab}>
        {tab === "chats" ? <ChatsScreen onOpen={openChat} onFindPeople={openPeople} onSearchMessages={() => push({ name: "search" })}
          onNewGroup={() => setStack([{ name: "tabs" }, { name: "newGroup" }])} requestCount={requestCount} update={update} /> : null}
        {tab === "explore" ? <ExploreScreen /> : null}
        {tab === "profile" ? <ProfileScreen onPage={(page) => push({ name: "page", page })} onPhrase={() => push({ name: "phrase" })} onStarred={() => push({ name: "starred" })} /> : null}
      </MotionView>
      <View style={[styles.nav, { paddingBottom: Math.max(insets.bottom, 10) }]} accessibilityRole="tablist">
        {TABS.map((item) => {
          const on = item.key === tab;
          const badge = item.key === "chats" && requestCount > 0;
          return (
            <Pressable key={item.key} onPress={() => setTab(item.key)} style={({ pressed }) => [styles.tab, on && styles.activeTab, pressed && { opacity: 0.7 }]} accessibilityRole="tab"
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
    </View>
  );

  // Always [content, call]: the call keeps its place, so it isn't remounted (and
  // its state kept) when you move between tabs and chats while it's minimised.
  return (
    <View style={{ flex: 1, backgroundColor: colors.ground }}>
      {/* While locked, screen readers can't reach what's under the lock either. */}
      <View style={{ flex: 1 }} collapsable={false} importantForAccessibility={showLock ? "no-hide-descendants" : "auto"} accessibilityElementsHidden={showLock}>
        {screen || tabs}
      </View>
      {/* Above the chats, under any call: a locked phone can still answer. */}
      {showLock ? (lock.ready ? <LockScreen /> : <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.ground, zIndex: 40 }]} />) : null}
      {callLayer}
    </View>
  );
}

const styles = StyleSheet.create({
  callLayer: { zIndex: 100, elevation: 100 },
  nav: { flexDirection: "row", gap: 8, paddingHorizontal: 16, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.surface, paddingTop: 10 },
  tab: { flex: 1, alignItems: "center", gap: 4, minHeight: 56, borderRadius: 18, justifyContent: "center" },
  activeTab: { backgroundColor: colors.accentSoft },
  badge: { position: "absolute", top: -6, right: -12, minWidth: 18, height: 18, borderRadius: 9, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 },
});
