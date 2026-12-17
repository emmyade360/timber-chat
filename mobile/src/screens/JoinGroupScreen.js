// Joining a group: from a link somebody sent, or by finding a public group.
import { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useApp } from "../app/AppContext";
import { inviteCodeFrom } from "../services/links";
import { Avatar, Button, Card, Header, Screen, T } from "../ui/components";
import Icon from "../ui/Icon";
import { colors, fonts } from "../ui/theme";

export default function JoinGroupScreen({ onBack, onJoined, code: incoming }) {
  const { services } = useApp();
  const [text, setText] = useState(incoming || "");
  const [results, setResults] = useState([]);
  const [preview, setPreview] = useState(null);
  const [problem, setProblem] = useState(null);
  const [busy, setBusy] = useState(false);

  const code = inviteCodeFrom(text);

  const changeText = (value) => {
    setText(value);
    setProblem(null);
    setPreview(null);
    setResults([]);
  };

  // A link: show the group before joining. Otherwise search public groups.
  useEffect(() => {
    let active = true;
    const query = text.trim();
    if (code) {
      services?.client.previewInvite(code)
        .then((group) => { if (active) setPreview(group); })
        .catch((error) => { if (active) { setPreview(null); setProblem(error?.message || "That link doesn't work."); } });
      return () => { active = false; };
    }
    if (query.length < 2) {
      return () => { active = false; };
    }
    const timer = setTimeout(() => {
      services?.client.searchGroups(query)
        .then((found) => { if (active) setResults(found); })
        .catch(() => { if (active) setResults([]); });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [text, code, services]);

  const join = async (joinCode, alreadyIn, groupId) => {
    if (alreadyIn) return onJoined(groupId);
    setBusy(true);
    try {
      const group = await services.client.joinGroup(joinCode);
      onJoined(group.id);
    } catch (error) {
      Alert.alert("Couldn't join", error?.message || "Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Header title="Join a group" onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <View style={styles.searchWrap}>
          <Icon name="search" size={18} color={colors.muted} />
          <TextInput
            value={text}
            onChangeText={changeText}
            placeholder="Paste a link, or search by name"
            placeholderTextColor={colors.faint}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus={!incoming}
            accessibilityLabel="Group link or name"
            style={styles.input}
          />
        </View>

        {problem ? <T style={styles.problem}>{problem}</T> : null}

        {preview ? (
          <Card>
            <View style={styles.previewRow}>
              <Avatar name={preview.name} size={48} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <T weight="bold" style={{ fontSize: 17 }} numberOfLines={2}>{preview.name}</T>
                <T style={{ fontSize: 13, color: colors.muted }}>
                  {preview.members} {preview.members === 1 ? "member" : "members"} · {preview.visibility === "public" ? "Public" : "Private"}
                </T>
              </View>
            </View>
            <View style={{ paddingHorizontal: 16, paddingBottom: 16 }}>
              <Button label={preview.joined ? "Open group" : busy ? "Joining…" : "Join group"} busy={busy}
                onPress={() => join(code, preview.joined, preview.id)} />
            </View>
          </Card>
        ) : null}

        {results.length ? (
          <Card>
            {results.map((group, index) => (
              <Pressable key={group.id} onPress={() => join(group.invite_code, group.joined, group.id)} accessibilityRole="button"
                style={({ pressed }) => [styles.row, index > 0 && styles.rowLine, pressed && { backgroundColor: colors.field }]}>
                <Avatar name={group.name} size={40} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <T weight="semibold" style={{ fontSize: 15 }} numberOfLines={1}>{group.name}</T>
                  <T style={{ fontSize: 12.5, color: colors.muted }}>{group.members} {group.members === 1 ? "member" : "members"}</T>
                </View>
                <T weight="semibold" style={{ fontSize: 14, color: colors.accent }}>{group.joined ? "Open" : "Join"}</T>
              </Pressable>
            ))}
          </Card>
        ) : null}

        {!preview && !results.length && !problem ? (
          <T style={styles.note}>
            {text.trim().length >= 2
              ? "No public group by that name."
              : "Public groups can be found by name. Private ones need their link."}
          </T>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, paddingTop: 4, gap: 14, paddingBottom: 40 },
  searchWrap: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, height: 52, borderRadius: 26, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  input: { flex: 1, fontSize: 16, fontFamily: fonts.regular, color: colors.ink },
  previewRow: { flexDirection: "row", alignItems: "center", gap: 12, padding: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10, minHeight: 62 },
  rowLine: { borderTopWidth: 1, borderTopColor: colors.line },
  problem: { fontSize: 14, color: colors.danger, paddingHorizontal: 6 },
  note: { fontSize: 13.5, lineHeight: 20, color: colors.muted, paddingHorizontal: 6 },
});
