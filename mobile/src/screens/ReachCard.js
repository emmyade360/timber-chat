import { StyleSheet, View } from "react-native";
import { useApp } from "../app/AppContext";
import { needsAutoStart, useDelivery } from "../services/delivery";
import { Button, T } from "../ui/components";
import { colors } from "../ui/theme";

function Step({ title, body, action, onPress }) {
  return (
    <View style={styles.step}>
      <View style={styles.mark} />
      <View style={{ flex: 1, gap: 2 }}>
        <T weight="bold" style={{ fontSize: 15 }}>{title}</T>
        <T style={{ fontSize: 13, color: colors.muted, lineHeight: 18 }}>{body}</T>
      </View>
      <Button label={action} small onPress={onPress} />
    </View>
  );
}

/** Top of the chat list until messages and calls can reach a closed app. */
export default function ReachCard() {
  const { services } = useApp();
  const delivery = useDelivery(services?.session);
  if (!delivery.loaded || delivery.complete || delivery.dismissed) return null;
  const { actions } = delivery;
  return (
    <View style={styles.card} accessibilityRole="summary">
      <T weight="bold" style={{ fontSize: 16 }}>Keep messages and calls coming</T>
      {!delivery.notifications ? <Step title="Notifications" body="Get alerts when the app is closed" action="Allow" onPress={actions.allowNotifications} /> : null}
      {!delivery.battery ? <Step title="Run in the background" body="Avoid battery saving delays" action="Allow" onPress={actions.allowBackground} /> : null}
      {needsAutoStart && !delivery.autostart ? <Step title="Auto-start" body="Allow delivery after a restart" action="Open" onPress={actions.openAutoStart} /> : null}
      <View style={{ alignItems: "flex-end" }}>
        <Button label="Later" small variant="ghost" onPress={actions.dismiss} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: 16, marginVertical: 8, padding: 16, borderRadius: 20, backgroundColor: colors.accentSoft, gap: 8 },
  step: { flexDirection: "row", alignItems: "center", gap: 12, paddingTop: 4 },
  mark: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: colors.online, alignItems: "center", justifyContent: "center" },
});
