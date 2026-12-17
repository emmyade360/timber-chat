import Constants from "expo-constants";
import { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useApp, useClientEvents } from "../app/AppContext";
import { useMe } from "../services/me";
import { usePermissions } from "../services/permissions";
import { Avatar, Button, Card, ConnectionDot, LinkRow, PermissionCard, Screen, T } from "../ui/components";
import Icon from "../ui/Icon";
import { colors, fonts } from "../ui/theme";
import ReachCard from "./ReachCard";

const MAX_BIO = 140;

/** The Profile tab: who you are, then one row per group of settings. */
export default function ProfileScreen({ onPage, onPhrase, onStarred }) {
  const { account, services } = useApp();
  const { me, patch } = useMe(services);
  const permissions = usePermissions(services?.session);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  useClientEvents(["status"]);

  const allowedCount = permissions.items.filter(({ key }) => permissions.allowed[key]).length;

  const startEdit = () => {
    setDraft(me?.bio || "");
    setEditing(true);
  };

  const saveBio = async () => {
    const previous = me?.bio || "";
    setSaving(true);
    try {
      const result = await services.session.authed("/api/me/profile", { method: "PATCH", body: { bio: draft } });
      patch({ bio: result.bio });
      setEditing(false);
    } catch {
      patch({ bio: previous });
      Alert.alert("Couldn't save your bio", "Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen edges={["top"]}>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <View style={styles.heading}>
          <T weight="heavy" style={styles.title} accessibilityRole="header">Profile</T>
          <ConnectionDot status={services?.client.status} />
        </View>

        <Card style={styles.profile}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
            <Avatar name={account?.username || "?"} size={68} />
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <T weight="heavy" style={{ fontSize: 22 }} numberOfLines={1}>@{account?.username}</T>
              <T style={{ fontSize: 13, color: colors.muted }}>{me?.explore ? "Visible in Explore" : "Only contacts can reach you"}</T>
            </View>
          </View>
          {editing ? (
            <View style={{ gap: 10 }}>
              <TextInput value={draft} onChangeText={(text) => setDraft(text.slice(0, MAX_BIO))} placeholder="A line about you, shown in Explore"
                placeholderTextColor={colors.faint} style={styles.bioInput} multiline maxLength={MAX_BIO} autoFocus accessibilityLabel="Bio" />
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <T style={{ flex: 1, fontSize: 12, color: colors.faint }}>{draft.length}/{MAX_BIO}</T>
                <Button label="Cancel" small variant="secondary" onPress={() => setEditing(false)} disabled={saving} />
                <Button label="Save" small onPress={saveBio} busy={saving} />
              </View>
            </View>
          ) : (
            <Pressable onPress={startEdit} accessibilityRole="button" accessibilityLabel={me?.bio ? `Bio: ${me.bio}. Edit` : "Add a bio"}
              style={({ pressed }) => [styles.bio, pressed && { backgroundColor: colors.field }]}>
              <T style={{ flex: 1, fontSize: 15, lineHeight: 21, color: me?.bio ? colors.ink : colors.muted }}>{me?.bio || "Add a short bio. People see it in Explore."}</T>
              <Icon name="edit" size={18} color={colors.accent} />
            </Pressable>
          )}
        </Card>

        {!account?.backedUp ? (
          <PermissionCard icon="key" title="Save your recovery phrase" body="The only way back in if you lose this phone" action="Back up" onPress={onPhrase} />
        ) : null}

        <ReachCard />

        <Card>
          <LinkRow first icon="star" title="Starred messages" summary="Messages you kept" onPress={onStarred} />
        </Card>
        <Card>
          <LinkRow first icon="shield" title="Privacy" summary="Last seen, read receipts, Explore" onPress={() => onPage("privacy")} />
          <LinkRow icon="bell" title="Notifications" summary="Messages, contact requests, calls" onPress={() => onPage("notifications")} />
          <LinkRow icon="lock" title="Permissions" summary={permissions.loaded ? `${allowedCount} of ${permissions.items.length} allowed` : "Microphone, camera, location…"} onPress={() => onPage("permissions")} />
          <LinkRow icon="key" title="Security & recovery" summary={account?.backedUp ? "Recovery phrase saved" : "Recovery phrase not saved yet"} onPress={() => onPage("security")} />
        </Card>

        <Card>
          <LinkRow first icon="user" title="Account" summary="Sign out or delete your account" onPress={() => onPage("account")} />
        </Card>

        <T style={styles.version}>TimbaChat {Constants.expoConfig?.version || ""}</T>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, paddingTop: 12, gap: 14, paddingBottom: 32 },
  heading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 4 },
  title: { fontSize: 32, letterSpacing: -0.8 },
  profile: { padding: 16, gap: 14 },
  bio: { flexDirection: "row", alignItems: "center", gap: 12, padding: 12, paddingHorizontal: 14, borderRadius: 14, backgroundColor: colors.ground },
  bioInput: {
    minHeight: 72, borderRadius: 14, borderWidth: 1.5, borderColor: colors.accent, backgroundColor: colors.field,
    paddingHorizontal: 14, paddingVertical: 10, fontSize: 15, fontFamily: fonts.regular, color: colors.ink, textAlignVertical: "top",
  },
  version: { textAlign: "center", color: colors.faint, fontSize: 12, marginTop: 4 },
});
