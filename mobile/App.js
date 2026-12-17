import { Manrope_400Regular, Manrope_500Medium, Manrope_600SemiBold, Manrope_700Bold, Manrope_800ExtraBold, useFonts } from "@expo-google-fonts/manrope";
import { StatusBar } from "expo-status-bar";
import { AccessibilityInfo, ActivityIndicator, DevSettings, Pressable, Text, View } from "react-native";
import React from "react";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AppProvider, useApp } from "./src/app/AppContext";
import MainNavigator from "./src/screens/MainNavigator";
import RestoreScreen from "./src/screens/RestoreScreen";
import SignInScreen from "./src/screens/SignInScreen";
import WelcomeScreen from "./src/screens/WelcomeScreen";
import { colors } from "./src/ui/theme";

function StartupScreen({ message = "Starting securely…", action }) {
  return (
    <View style={{ flex: 1, backgroundColor: colors.ground, alignItems: "center", justifyContent: "center", padding: 32 }}>
      <View style={{ width: 68, height: 68, borderRadius: 22, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center", marginBottom: 22 }}>
        <Text style={{ color: "#FFFFFF", fontSize: 34, fontWeight: "800" }}>T</Text>
      </View>
      <Text style={{ color: colors.ink, fontSize: 25, fontWeight: "800", letterSpacing: -0.4 }}>TimbaChat</Text>
      <Text style={{ color: colors.muted, fontSize: 15, textAlign: "center", marginTop: 10, lineHeight: 22 }}>{message}</Text>
      {action ? (
        <Pressable onPress={action} accessibilityRole="button" style={{ marginTop: 24, minHeight: 48, paddingHorizontal: 22, borderRadius: 24, backgroundColor: colors.accent, justifyContent: "center" }}>
          <Text style={{ color: "#FFFFFF", fontSize: 15, fontWeight: "700" }}>Try again</Text>
        </Pressable>
      ) : <ActivityIndicator color={colors.accent} style={{ marginTop: 22 }} />}
    </View>
  );
}

class AppErrorBoundary extends React.Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    return <StartupScreen message="TimbaChat could not finish opening." action={() => DevSettings.reload()} />;
  }
}

function RevealGate({ phase, children }) {
  const [reduce, setReduce] = React.useState(false);
  const [showMask, setShowMask] = React.useState(false);
  React.useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled().then((on) => { if (active) setReduce(on); }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => { active = false; sub.remove(); };
  }, []);
  React.useEffect(() => {
    if (phase !== "loading" || reduce) {
      setShowMask(false);
      return undefined;
    }
    setShowMask(false);
    const reveal = setTimeout(() => setShowMask(true), 400);
    const hide = setTimeout(() => setShowMask(false), 600);
    return () => { clearTimeout(reveal); clearTimeout(hide); };
  }, [phase, reduce]);
  if (phase === "loading" && showMask) return <StartupScreen message="Loading your private chats…" />;
  return children;
}

function RootContent({ phase }) {
  if (phase === "loading") return <View style={{ flex: 1, backgroundColor: colors.ground }} />;
  return (
    <>
      <StatusBar style="dark" />
      {phase === "welcome" ? <WelcomeScreen /> : null}
      {phase === "restore" ? <RestoreScreen /> : null}
      {phase === "signin" ? <SignInScreen /> : null}
      {phase === "main" ? <MainNavigator /> : null}
    </>
  );
}

function Root() {
  const { phase } = useApp();
  return <RevealGate phase={phase}><RootContent phase={phase} /></RevealGate>;
}

export default function App() {
  const [fontsLoaded] = useFonts({ Manrope_400Regular, Manrope_500Medium, Manrope_600SemiBold, Manrope_700Bold, Manrope_800ExtraBold });
  const [fontFallback, setFontFallback] = React.useState(false);
  React.useEffect(() => {
    if (fontsLoaded) return undefined;
    const timer = setTimeout(() => setFontFallback(true), 8000);
    return () => clearTimeout(timer);
  }, [fontsLoaded]);
  if (!fontsLoaded && !fontFallback) return <StartupScreen message="Preparing your private space…" />;
  return (
    <AppErrorBoundary>
      <SafeAreaProvider>
        <KeyboardProvider>
          <AppProvider>
            <Root />
          </AppProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </AppErrorBoundary>
  );
}
