// Making a group: a name, who can find it, and which contacts start in it.
import { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useApp } from "../app/AppContext";
import { Avatar, Button, Card, Header, Screen, T } from "../ui/components";
import Icon from "../ui/Icon";
import { colors, fonts } from "../ui/theme";

const MAX_NAME = 40;

/** Public or private, explained in the words that matter to people. */
function Choice({ icon, title, body, on, onPress }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ selected: on }}
      style={[styles.choice, on && styles.choiceOn]}>
      <View style={[styles.choiceIcon, on && { backgroundColor: colors.accent }]}>
        <Icon name={icon} size={18} color={on ? colors.onAccent : colors.accent} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <T weight="bold" style={{ fontSize: 15 }}>{title}</T>
        <T style={{ fontSize: 13, color: colors.muted, lineHeight: 18 }}>{body}</T>
      </View>
      {on ? <Icon name="check" size={18} color={colors.accent} /> : null}
    </Pressable>
  );
}

export default function NewGroupScreen({ onBack, onCreated }) {
  const { services } = useApp();
  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState("private");
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);
  const contacts = services?.repo.contacts().filter((c) => !c.removed) || [];

  const toggle = (id) => setPicked((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));

  const create = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      const group = await services.client.createGroup(name.trim(), visibility);
      // Anyone who couldn't be added (blocked, or gone) just isn't in it.
      for (const id of picked) await services.client.addToGroup(group.id, id).catch(() => {});
      onCreated(group.id);
    } catch (error) {
      setBusy(false);
      Alert.alert("Couldn't create the group", error?.message || "Check your connection and try again.");
    }
  };

  return (
    <Screen>
      <Header title="New group" onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <TextInput
          value={name}
          onChangeText={setName}
          placeholder="Group name"
          placeholderTextColor={colors.faint}
          maxLength={MAX_NAME}
          autoFocus
          accessibilityLabel="Group name"
          style={styles.input}
        />
        <View accessibilityRole="radiogroup" style={{ gap: 10 }}>
          <Choice icon="lock" title="Private" on={visibility === "private"} onPress={() => setVisibility("private")}
            body="Not listed anywhere. People join with the link you share." />
          <Choice icon="search" title="Public" on={visibility === "public"} onPress={() => setVisibility("public")}
            body="Anyone can find it by name and join. The link works too." />
        </View>

        {contacts.length ? (
          <>
            <T weight="semibold" style={styles.label}>Add contacts{picked.length ? ` · ${picked.length}` : ""}</T>
            <Card>
              {contacts.map((contact, index) => {
                const on = picked.includes(contact.id);
                return (
                  <Pressable key={contact.id} onPress={() => toggle(contact.id)} accessibilityRole="checkbox" accessibilityState={{ checked: on }}
                    style={({ pressed }) => [styles.person, index > 0 && styles.personLine, pressed && { backgroundColor: colors.field }]}>
                    <Avatar name={contact.username} size={40} />
                    <T weight="medium" style={{ flex: 1, fontSize: 15 }} numberOfLines={1}>{contact.username}</T>
                    <View style={[styles.tick, on && styles.tickOn]}>{on ? <Icon name="check" size={14} color="#FFFFFF" strokeWidth={2.5} /> : null}</View>
                  </Pressable>
                );
              })}
            </Card>
          </>
        ) : (
          <T style={styles.note}>You have no contacts yet. Create the group, then share its link.</T>
        )}
        <Button label={busy ? "Creating…" : "Create group"} onPress={create} busy={busy} disabled={!name.trim()} />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, paddingTop: 4, gap: 14, paddingBottom: 40 },
  input: { minHeight: 56, borderRadius: 28, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, paddingHorizontal: 20, fontSize: 17, fontFamily: fonts.medium, color: colors.ink },
  choice: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 20, borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.surface },
  choiceOn: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  choiceIcon: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.accentSoft, alignItems: "center", justifyContent: "center" },
  label: { fontSize: 13, color: colors.muted, paddingHorizontal: 6, paddingTop: 4 },
  person: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10, minHeight: 60 },
  personLine: { borderTopWidth: 1, borderTopColor: colors.line },
  tick: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, borderColor: colors.line, alignItems: "center", justifyContent: "center" },
  tickOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  note: { fontSize: 13, lineHeight: 19, color: colors.muted, paddingHorizontal: 6 },
});
