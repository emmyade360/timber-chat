import { usePreventScreenCapture } from "expo-screen-capture";
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useApp } from "../app/AppContext";
import { checkPhrase } from "../data/identityStore";
import { Button, Header, Screen, T } from "../ui/components";
import { colors, fonts } from "../ui/theme";

export default function RestoreScreen() {
  const { actions, notice } = useApp();
  usePreventScreenCapture(); // the phrase is the account: no screenshots or recordings
  const [phrase, setPhrase] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const count = phrase.trim() ? phrase.trim().split(/\s+/).length : 0;

  const restore = async () => {
    const check = checkPhrase(phrase);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setBusy(true);
    try {
      await actions.restore(check.phrase);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Header title="Recovery phrase" onBack={actions.showWelcome} />
      <KeyboardAwareScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" bottomOffset={24}>
        <T style={styles.lead}>Type the 12 words you saved, in order, separated by spaces. Your username and contacts come back; old chats stay on the phone you lost.</T>
        <TextInput
          value={phrase}
          onChangeText={(text) => { setPhrase(text.toLowerCase()); setError(null); }}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          spellCheck={false}
          // Tells Android keyboards not to learn or suggest these words.
          keyboardType="visible-password"
          secureTextEntry={false}
          placeholder="word word word …"
          placeholderTextColor={colors.faint}
          accessibilityLabel="Recovery phrase"
          style={[styles.input, (error || notice) && { borderColor: colors.danger }]}
        />
        <View style={styles.meta}>
          <T style={{ color: error || notice ? colors.danger : colors.muted, fontSize: 13, flex: 1 }}>{error || notice || "Never type these words anywhere except TimberChat."}</T>
          <T weight="semibold" style={{ color: colors.muted, fontSize: 13 }}>{count}/12</T>
        </View>
        <Button label="Restore my account" onPress={restore} busy={busy} />
      </KeyboardAwareScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: 24, gap: 16 },
  lead: { fontSize: 16, lineHeight: 24, color: colors.muted },
  input: {
    minHeight: 150, borderRadius: 20, borderWidth: 1.5, borderColor: colors.accent, backgroundColor: colors.field,
    padding: 18, fontSize: 18, lineHeight: 28, fontFamily: fonts.medium, color: colors.ink, textAlignVertical: "top",
  },
  meta: { flexDirection: "row", gap: 12 },
});
