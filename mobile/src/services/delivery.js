// What it takes for messages and calls to arrive while TimbaChat is closed:
// notification permission, an exemption from battery optimisation, and (on
// Infinix, Tecno, Xiaomi and similar) Auto-start.
import * as SecureStore from "expo-secure-store";
import * as Device from "expo-device";
import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import { incomingCall } from "../../modules/incoming-call";
import { askForNotifications, notificationsAllowed, registerDevice } from "./push";

const AUTOSTART_KEY = "tc_autostart_opened";
const DISMISSED_KEY = "tc_reach_dismissed";
const deviceBrand = `${Device.brand || ""} ${Device.manufacturer || ""}`.toLowerCase();
export const needsAutoStart = ["infinix", "tecno", "xiaomi", "redmi", "poco", "oppo", "vivo", "realme", "huawei", "honor"]
  .some((brand) => deviceBrand.includes(brand));

async function readDeliveryState() {
  const [notifications, autostart, dismissed] = await Promise.all([
    notificationsAllowed().catch(() => false),
    SecureStore.getItemAsync(AUTOSTART_KEY),
    SecureStore.getItemAsync(DISMISSED_KEY),
  ]);
  return {
    loaded: true,
    notifications,
    battery: incomingCall.isIgnoringBatteryOptimizations(),
    autostart: !needsAutoStart || autostart === "1",
    dismissed: dismissed === "1",
  };
}

export function useDelivery(session) {
  const [state, setState] = useState({ loaded: false, notifications: true, battery: true, autostart: true, dismissed: true });

  const refresh = useCallback(() => readDeliveryState().then(setState).catch(() => {}), []);

  useEffect(() => {
    refresh();
    // Each step happens in system settings; re-check when the app comes back.
    const sub = AppState.addEventListener("change", (next) => { if (next === "active") refresh(); });
    return () => sub.remove();
  }, [refresh]);

  const actions = {
    async allowNotifications() {
      if (await askForNotifications()) {
        registerDevice(session).catch(() => {});
        refresh();
      } else {
        const { Linking } = await import("react-native");
        Linking.openSettings();
      }
    },
    allowBackground() {
      incomingCall.requestIgnoreBatteryOptimizations();
    },
    async openAutoStart() {
      incomingCall.openAutoStartSettings();
      await SecureStore.setItemAsync(AUTOSTART_KEY, "1");
      refresh();
    },
    async dismiss() {
      await SecureStore.setItemAsync(DISMISSED_KEY, "1");
      refresh();
    },
  };

  const complete = state.notifications && state.battery && state.autostart;
  return { ...state, complete, actions };
}
