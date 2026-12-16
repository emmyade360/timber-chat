// Push notifications: messages and contact requests while the app is closed.
// The server sends them only when this phone has no live connection.
import * as Notifications from "expo-notifications";
import { AndroidImportance, AndroidNotificationVisibility } from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

let currentConversation = null;
export const setOpenConversation = (id) => { currentConversation = id; };
/** The chat on screen right now, if any. */
export const openConversation = () => currentConversation;

Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const data = notification.request.content.data || {};
    const remote = notification.request.trigger?.remoteMessage?.data || {};
    const conversation = data.conversation_id || remote.conversation_id;
    const show = !(conversation && conversation === currentConversation);
    return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
  },
});

export async function createChannels() {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync("messages", {
    name: "Messages",
    importance: AndroidImportance.HIGH,
    vibrationPattern: [0, 200, 120, 200],
    lockscreenVisibility: AndroidNotificationVisibility.PRIVATE,
  });
  await Notifications.setNotificationChannelAsync("requests", {
    name: "Contact requests",
    importance: AndroidImportance.DEFAULT,
  });
}

export async function notificationsAllowed() {
  return (await Notifications.getPermissionsAsync()).granted;
}

export async function askForNotifications() {
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) return false;
  return (await Notifications.requestPermissionsAsync()).granted;
}

/**
 * Shows Android's notification prompt once, right after a new or restored
 * account signs in, so messages and calls can reach a closed app from day one.
 * Declining is respected: the chat-list card and Settings still offer it.
 */
export async function askForNotificationsOnce() {
  if (await notificationsAllowed()) return true;
  if (await SecureStore.getItemAsync("tc_asked_notifications")) return false;
  await SecureStore.setItemAsync("tc_asked_notifications", "1");
  return askForNotifications();
}

/** Sends this phone's FCM token to the server, now and whenever it changes. */
export async function registerDevice(session) {
  if (!(await notificationsAllowed())) return () => {};
  const save = async (token) => {
    await session.authed("/api/devices", { method: "POST", body: { token, platform: "android" } });
    await SecureStore.setItemAsync("tc_push_token", token);
  };
  try {
    const { data } = await Notifications.getDevicePushTokenAsync();
    await save(data);
  } catch {}
  const subscription = Notifications.addPushTokenListener(({ data }) => { save(data).catch(() => {}); });
  return () => subscription.remove();
}

export async function unregisterDevice(session) {
  const token = await SecureStore.getItemAsync("tc_push_token");
  if (token) await session.authed("/api/devices", { method: "DELETE", body: { token } }).catch(() => {});
  await SecureStore.deleteItemAsync("tc_push_token");
}

/** The conversation a tapped notification points at, if any. */
export function conversationFrom(response) {
  const content = response?.notification?.request?.content?.data || {};
  const remote = response?.notification?.request?.trigger?.remoteMessage?.data || {};
  return content.conversation_id || remote.conversation_id || null;
}
