// Covers the app while it's locked. Calls still show above it, so a locked phone
// can answer; the chats stay hidden until the PIN is typed.
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { SafeAreaView } from "react-native-safe-area-context";
import { useApp } from "../app/AppContext";
import { checkPhrase } from "../data/identityStore";
import { appLock } from "../services/appLock";
import { Button, T } from "../ui/components";
import Logo from "../ui/Logo";
import PinPad from "../ui/PinPad";
import { colors, fonts } from "../ui/theme";

function ForgotPin({ onCancel }) {
  const { account } = useApp();
  const [phrase, setPhrase] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const remove = async () => {
    const check = checkPhrase(phrase);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setBusy(true);
    const removed = await appLock.turnOffWithPhrase(check.phrase, account?.phrase);
    setBusy(false);
    if (!removed) setError("Those aren't this account's 12 words.");
  };

  return (
    <KeyboardAwareScrollView contentContainerStyle={styles.forgot} keyboardShouldPersistTaps="handled" bottomOffset={24}>
      <T weight="heavy" style={styles.title}>Forgot your PIN?</T>
      <T style={styles.lead}>Type your 12-word recovery phrase. It proves this is your account, and turns the lock off. Your chats stay.</T>
      <TextInput
        value={phrase}
        onChangeText={(text) => { setPhrase(text.toLowerCase()); setError(null); }}
        multiline
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        importantForAutofill="no"
        spellCheck={false}
        keyboardType="visible-password"
        placeholder="word word word …"
        placeholderTextColor={colors.faint}
        accessibilityLabel="Recovery phrase"
        style={[styles.input, error && { borderColor: colors.danger }]}
      />
      {error ? <T style={styles.error}>{error}</T> : null}
      <Button label="Turn off the lock" onPress={remove} busy={busy} disabled={!phrase.trim()} />
      <Button label="Back to PIN" variant="ghost" onPress={onCancel} />
    </KeyboardAwareScrollView>
  );
}

export default function LockScreen() {
  const [forgot, setForgot] = useState(false);
  return (
    <SafeAreaView style={styles.root} edges={["top", "bottom"]}>
      {forgot ? <ForgotPin onCancel={() => setForgot(false)} /> : (
        <>
          <View style={styles.mark}><Logo size={56} /></View>
          <PinPad
            title="Enter your PIN"
            subtitle="TimberChat is locked"
            initialWaitMs={appLock.waitLeft()}
            onComplete={(pin) => appLock.unlock(pin)}
            footer={<Button label="Forgot PIN?" variant="ghost" onPress={() => setForgot(true)} />}
          />
        </>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { ...StyleSheet.absoluteFill, backgroundColor: colors.ground, zIndex: 40 },
  mark: { alignItems: "center", paddingTop: 24 },
  forgot: { padding: 24, gap: 14, paddingTop: 48 },
  title: { fontSize: 24, color: colors.ink },
  lead: { fontSize: 15, lineHeight: 22, color: colors.muted },
  input: {
    minHeight: 120, borderRadius: 20, borderWidth: 1.5, borderColor: colors.line, backgroundColor: colors.surface,
    padding: 16, fontSize: 17, lineHeight: 26, color: colors.ink, fontFamily: fonts.medium, textAlignVertical: "top",
  },
  error: { color: colors.danger, fontSize: 14 },
});
