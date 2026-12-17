import { usePreventScreenCapture } from "expo-screen-capture";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useApp } from "../app/AppContext";
import { Button, Header, Screen, T } from "../ui/components";
import Icon from "../ui/Icon";
import { colors } from "../ui/theme";

export default function PhraseScreen({ onBack }) {
  usePreventScreenCapture(); // no screenshots or screen recording while the words can show
  const { account, actions } = useApp();
  const [shown, setShown] = useState(false);
  const words = (account?.phrase || "").split(" ");

  const done = async () => {
    await actions.backedUp();
    onBack();
  };

  return (
    <Screen>
      <Header title="Recovery phrase" onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body}>
        <T style={styles.lead}>
          These 12 words are your account. Write them on paper, in order, and keep them somewhere safe. Anyone with them can sign in as you.
        </T>
        {shown ? (
          <View style={styles.grid} accessibilityLabel={`Recovery phrase: ${words.join(", ")}`}>
            {words.map((word, i) => (
              <View key={i} style={styles.word}>
                <T style={{ color: colors.muted, width: 26 }}>{i + 1}</T>
                <T weight="bold" style={{ fontSize: 17 }}>{word}</T>
              </View>
            ))}
          </View>
        ) : (
          <View style={styles.hidden}>
            <Icon name="lock" size={28} color={colors.muted} />
            <T style={{ color: colors.muted, textAlign: "center" }}>Make sure nobody can see your screen.</T>
            <Button label="Show my words" small onPress={() => setShown(true)} />
          </View>
        )}
        <T style={styles.warn}>Never type them into a website, a message or a cloud note. TimberChat will never ask for them except to restore your account.</T>
        {shown ? <Button label="I've written them down" onPress={done} /> : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  body: { padding: 20, gap: 18 },
  lead: { fontSize: 16, lineHeight: 24 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  word: { width: "47%", flexDirection: "row", alignItems: "center", paddingHorizontal: 14, paddingVertical: 12, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  hidden: { alignItems: "center", gap: 12, padding: 28, borderRadius: 20, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  warn: { fontSize: 13, lineHeight: 20, color: colors.muted },
});
