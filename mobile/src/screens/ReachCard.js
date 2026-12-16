import { View } from "react-native";
import { useApp } from "../app/AppContext";
import { usePermissions } from "../services/permissions";
import { PermissionCard } from "../ui/components";

/** What it takes for messages and calls to reach a closed app, in order. */
const DELIVERY = ["notifications", "background", "autostart"];

/** Top of the chat list: one small card for the next thing to allow, until each is done or closed. */
export default function ReachCard() {
  const { services } = useApp();
  const permissions = usePermissions(services?.session);
  if (!permissions.loaded) return null;
  const next = permissions.items.find(({ key }) => DELIVERY.includes(key) && !permissions.allowed[key] && !permissions.dismissed[key]);
  if (!next) return null;
  return (
    <View style={{ marginHorizontal: 16, marginVertical: 6 }}>
      <PermissionCard icon={next.icon} title={next.title} body={next.body} action={next.key === "autostart" ? "Open" : "Allow"}
        onPress={() => permissions.allow(next.key)} onClose={() => permissions.dismiss(next.key)} />
    </View>
  );
}
