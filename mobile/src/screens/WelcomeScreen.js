import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useApp } from "../app/AppContext";
import { Button, Field, Screen, T } from "../ui/components";
import Logo from "../ui/Logo";
import { colors } from "../ui/theme";

const USERNAME = /^[a-z0-9_]{3,20}$/;

export default function WelcomeScreen() {
  const { actions, notice } = useApp();
  const [username, setUsername] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    const name = username.trim().replace(/^@/, "").toLowerCase();
    if (!USERNAME.test(name)) {
      setError("Use 3 to 20 letters, numbers or _");
      return;
    }
    setBusy(true);
    try {
      await actions.createAccount(name);
    } catch (e) {
      setError(e.message || "Something went wrong. Try again.");
      setBusy(false);
    }
  };

  return (
    <Screen>
      <KeyboardAwareScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" bottomOffset={24}>
        <Logo size={72} background={colors.accent} color="#FFFFFF" />
        <T weight="heavy" style={styles.title}>TimbaChat</T>
        <T style={styles.lead}>Private chats that live on your phone. No email, no phone number.</T>
        <View style={{ flex: 1, minHeight: 32 }} />
        <Field
          label="Choose a username"
          value={username}
          onChangeText={(text) => { setUsername(text); setError(null); }}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          maxLength={21}
          placeholder="e.g. ada_o"
          returnKeyType="go"
          onSubmitEditing={create}
          error={error || notice}
          hint="People find you by this name: letters, numbers and _"
        />
        <Button label="Create account" onPress={create} busy={busy} />
        <Button label="I have a recovery phrase" variant="ghost" onPress={actions.showRestore} disabled={busy} />
      </KeyboardAwareScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { flexGrow: 1, padding: 28, paddingTop: 64, gap: 16 },
  title: { fontSize: 34, marginTop: 12 },
  lead: { fontSize: 17, lineHeight: 26, color: colors.muted },
});
