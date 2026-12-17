// A group's details: who is in it, the invite link, and what admins can change.
import { useState } from "react";
import { Alert, Pressable, ScrollView, Share, StyleSheet, TextInput, View } from "react-native";
import { useApp, useClientEvents } from "../app/AppContext";
import { INVITE_BASE, inviteLink } from "../services/links";
import { Avatar, Button, Card, Header, Row, Screen, T, Toggle } from "../ui/components";
import Icon from "../ui/Icon";
import Sheet, { SheetRow } from "../ui/Sheet";
import { colors, fonts } from "../ui/theme";

let clipboard = null;
try {
  clipboard = require("expo-clipboard");
} catch {
  clipboard = null;
}

export default function GroupScreen({ groupId, onBack, onLeft }) {
  const { services } = useApp();
  useClientEvents(["groups"]);
  const group = services?.repo.group(groupId);
  const me = services?.identity.userId;
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(group?.name || "");
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState(null); // the member whose sheet is open
  const [adding, setAdding] = useState(false);

  if (!group) {
    return (
      <Screen>
        <Header title="Group" onBack={onBack} />
        <T style={styles.note}>You are not in this group any more.</T>
      </Screen>
    );
  }

  const iAmAdmin = group.members.some((m) => m.id === me && m.admin);
  const link = inviteLink(group.invite_code);
  const others = services.repo.contacts().filter((c) => !c.removed && !group.members.some((m) => m.id === c.id));

  const run = async (action, failure) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      Alert.alert(failure, error?.message || "Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async () => {
    if (!clipboard) return Alert.alert("Group link", link);
    await clipboard.setStringAsync(link).catch(() => {});
    Alert.alert("Copied", "The invite link is on your clipboard.");
  };

  const shareLink = () => Share.share({ message: `Join ${group.name} on TimberChat: ${link}` }).catch(() => {});

  const rename = () => run(async () => {
    await services.client.updateGroup(groupId, { name: name.trim() });
    setRenaming(false);
  }, "Couldn't rename the group");

  const setVisibility = (isPublic) => run(
    () => services.client.updateGroup(groupId, { visibility: isPublic ? "public" : "private" }),
    "Couldn't change who can find this group",
  );

  const removeMember = (member) => Alert.alert(
    `Remove ${member.username}?`,
    "They leave the group, and the invite link stops working for them. Only you can add them back.",
    [{ text: "Cancel", style: "cancel" }, { text: "Remove", style: "destructive", onPress: () => run(
      () => services.client.removeFromGroup(groupId, member.id), "Couldn't remove them") }],
  );

  const leave = () => Alert.alert(
    `Leave ${group.name}?`,
    "You stop getting its messages. The link still works, so you can come back.",
    [{ text: "Cancel", style: "cancel" }, { text: "Leave", style: "destructive", onPress: async () => {
      await run(() => services.client.removeFromGroup(groupId, me), "Couldn't leave the group");
      onLeft();
    } }],
  );

  return (
    <Screen>
      <Header title="Group" onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <View style={styles.hero}>
          <Avatar name={group.name} size={76} />
          {renaming ? (
            <View style={styles.renameRow}>
              <TextInput value={name} onChangeText={setName} maxLength={40} autoFocus accessibilityLabel="Group name" style={styles.input} />
              <Button label="Save" small onPress={rename} busy={busy} disabled={!name.trim()} />
            </View>
          ) : (
            <Pressable onPress={iAmAdmin ? () => { setName(group.name); setRenaming(true); } : undefined}
              accessibilityRole={iAmAdmin ? "button" : "text"} accessibilityLabel={iAmAdmin ? `${group.name}, rename` : group.name}
              style={styles.nameRow}>
              <T weight="heavy" style={styles.name} numberOfLines={2}>{group.name}</T>
              {iAmAdmin ? <Icon name="edit" size={16} color={colors.muted} /> : null}
            </Pressable>
          )}
          <T style={{ fontSize: 14, color: colors.muted }}>
            {group.members.length} {group.members.length === 1 ? "member" : "members"} · {group.visibility === "public" ? "Public" : "Private"}
          </T>
        </View>

        <Card>
          <Row first title="Invite link" subtitle={`${INVITE_BASE}/…`}
            right={<Button label="Copy" small variant="secondary" onPress={copyLink} />} />
          <Row title="Share the link" subtitle="Anyone you send it to can join" right={<Button label="Share" small variant="secondary" onPress={shareLink} />} />
          {iAmAdmin ? (
            <Row title="Anyone can find this group" subtitle={group.visibility === "public"
              ? "Listed in search by name"
              : "Private: only people with the link can join"}
              right={<Toggle label="Public group" disabled={busy} value={group.visibility === "public"} onValueChange={setVisibility} />} />
          ) : null}
        </Card>

        <View style={styles.membersHead}>
          <T weight="semibold" style={{ fontSize: 13, color: colors.muted }}>MEMBERS</T>
          {iAmAdmin && others.length ? <Button label="Add" small variant="secondary" onPress={() => setAdding(true)} /> : null}
        </View>
        <Card>
          {group.members.map((member, index) => (
            <Pressable key={member.id} disabled={!iAmAdmin || member.id === me}
              onPress={() => setPicked(member)} accessibilityRole={iAmAdmin && member.id !== me ? "button" : "text"}
              style={({ pressed }) => [styles.member, index > 0 && styles.memberLine, pressed && { backgroundColor: colors.field }]}>
              <Avatar name={member.username} size={40} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <T weight="semibold" style={{ fontSize: 15 }} numberOfLines={1}>
                  {member.username}{member.id === me ? " (you)" : ""}
                </T>
                {member.admin ? <T style={{ fontSize: 12.5, color: colors.accent }}>Admin</T> : null}
              </View>
              {iAmAdmin && member.id !== me ? <Icon name="chevron" size={16} color={colors.faint} /> : null}
            </Pressable>
          ))}
        </Card>

        <Button label="Leave group" variant="danger" onPress={leave} />
      </ScrollView>

      <Sheet visible={!!picked} onClose={() => setPicked(null)} title={picked?.username}>
        {picked && !picked.admin ? (
          <SheetRow Icon={Icon} icon="shield" label="Make admin" note="can add and remove people"
            onPress={() => { const member = picked; setPicked(null); run(() => services.client.makeGroupAdmin(groupId, member.id), "Couldn't make them an admin"); }} />
        ) : null}
        <SheetRow Icon={Icon} icon="trash" danger label="Remove from group"
          onPress={() => { const member = picked; setPicked(null); removeMember(member); }} />
      </Sheet>

      <Sheet visible={adding} onClose={() => setAdding(false)} title="Add a contact to this group">
        {others.map((contact) => (
          <SheetRow key={contact.id} Icon={Icon} icon="userPlus" label={contact.username}
            onPress={() => { setAdding(false); run(() => services.client.addToGroup(groupId, contact.id), "Couldn't add them"); }} />
        ))}
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, paddingTop: 4, gap: 14, paddingBottom: 40 },
  hero: { alignItems: "center", gap: 8, paddingVertical: 8 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20 },
  name: { fontSize: 24, letterSpacing: -0.4, textAlign: "center" },
  renameRow: { flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "stretch" },
  input: { flex: 1, minHeight: 48, borderRadius: 24, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, paddingHorizontal: 16, fontSize: 16, fontFamily: fonts.medium, color: colors.ink },
  membersHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 6, paddingTop: 4 },
  member: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10, minHeight: 62 },
  memberLine: { borderTopWidth: 1, borderTopColor: colors.line },
  note: { fontSize: 14, color: colors.muted, padding: 20 },
});
