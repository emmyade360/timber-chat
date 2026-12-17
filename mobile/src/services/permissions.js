// Every permission TimberChat uses, in one place: what it's for, whether it's
// allowed, and how to allow it. Profile > Permissions lists them all; the chat
// list and Explore show a small card for the one they need.
import * as Device from "expo-device";
import * as Location from "expo-location";
import { useCallback, useEffect, useState } from "react";
import { AppState, Linking, PermissionsAndroid } from "react-native";
import { incomingCall } from "../../modules/incoming-call";
import { sharedRepo } from "../data/sharedRepo.js";
import { askForNotifications, notificationsAllowed, registerDevice } from "./push";

const deviceBrand = `${Device.brand || ""} ${Device.manufacturer || ""}`.toLowerCase();
/** Phone makers that stop apps from starting after a restart unless allowed. */
export const needsAutoStart = ["infinix", "tecno", "itel", "xiaomi", "redmi", "poco", "oppo", "vivo", "realme", "huawei", "honor"]
  .some((brand) => deviceBrand.includes(brand));

const AUTOSTART_KEY = "perm_autostart_opened";
const dismissKey = (key) => `perm_dismissed_${key}`;

/** Android's runtime prompt, or its settings page once it won't ask again. */
async function askAndroid(permission) {
  const result = await PermissionsAndroid.request(permission);
  if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) Linking.openSettings();
  return result === PermissionsAndroid.RESULTS.GRANTED;
}

async function askLocation() {
  const current = await Location.getForegroundPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) {
    Linking.openSettings();
    return false;
  }
  return (await Location.requestForegroundPermissionsAsync()).granted;
}

export const PERMISSIONS = [
  { key: "notifications", icon: "bell", title: "Notifications", body: "Messages, requests and calls when the app is closed" },
  { key: "background", icon: "battery", title: "Run in the background", body: "Battery saving won't hold messages back" },
  { key: "autostart", icon: "power", title: "Auto-start", body: "Keep receiving after the phone restarts", onlyIf: () => needsAutoStart },
  { key: "fullscreen", icon: "ring", title: "Full-screen calls", body: "Calls light up the screen, even when locked" },
  { key: "microphone", icon: "mic", title: "Microphone", body: "For voice and video calls" },
  { key: "camera", icon: "camera", title: "Camera", body: "For video calls" },
  { key: "location", icon: "pin", title: "Approximate location", body: "Only for Explore, never stored precisely" },
].filter((item) => !item.onlyIf || item.onlyIf());

async function readState() {
  const repo = sharedRepo();
  const [notifications, microphone, camera, location] = await Promise.all([
    notificationsAllowed().catch(() => false),
    PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO).catch(() => false),
    PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA).catch(() => false),
    Location.getForegroundPermissionsAsync().then((result) => result.granted).catch(() => false),
  ]);
  const allowed = {
    notifications,
    background: incomingCall.isIgnoringBatteryOptimizations(),
    // Android can't tell us, so it counts as done once the screen was opened.
    autostart: repo.getValue(AUTOSTART_KEY) === "1",
    fullscreen: incomingCall.canUseFullScreenIntent(),
    microphone,
    camera,
    location,
  };
  const dismissed = Object.fromEntries(PERMISSIONS.map(({ key }) => [key, repo.getValue(dismissKey(key)) === "1"]));
  return { loaded: true, allowed, dismissed };
}

export function usePermissions(session) {
  const [state, setState] = useState({ loaded: false, allowed: {}, dismissed: {} });
  const refresh = useCallback(() => readState().then(setState).catch(() => {}), []);

  useEffect(() => {
    refresh();
    // Most of these change in system settings; look again on return.
    const sub = AppState.addEventListener("change", (next) => { if (next === "active") refresh(); });
    return () => sub.remove();
  }, [refresh]);

  const allow = useCallback(async (key) => {
    switch (key) {
      case "notifications":
        if (await askForNotifications()) registerDevice(session).catch(() => {});
        else Linking.openSettings();
        break;
      case "background":
        incomingCall.requestIgnoreBatteryOptimizations();
        break;
      case "autostart":
        incomingCall.openAutoStartSettings();
        sharedRepo().setValue(AUTOSTART_KEY, "1");
        break;
      case "fullscreen":
        incomingCall.openFullScreenIntentSettings();
        break;
      case "microphone":
        await askAndroid(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
        break;
      case "camera":
        await askAndroid(PermissionsAndroid.PERMISSIONS.CAMERA);
        break;
      case "location":
        await askLocation();
        break;
      default:
    }
    refresh();
  }, [session, refresh]);

  /** Opens the system page, to turn something off again. */
  const manage = useCallback((key) => {
    if (key === "background") incomingCall.requestIgnoreBatteryOptimizations();
    else if (key === "autostart") incomingCall.openAutoStartSettings();
    else if (key === "fullscreen") incomingCall.openFullScreenIntentSettings();
    else Linking.openSettings();
  }, []);

  const dismiss = useCallback((key) => {
    sharedRepo().setValue(dismissKey(key), "1");
    refresh();
  }, [refresh]);

  return { ...state, items: PERMISSIONS, allow, manage, dismiss, refresh };
}

export { askLocation };
