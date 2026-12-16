import { Manrope_400Regular, Manrope_500Medium, Manrope_600SemiBold, Manrope_700Bold, Manrope_800ExtraBold, useFonts } from "@expo-google-fonts/manrope";
import { StatusBar } from "expo-status-bar";
import { ActivityIndicator, View } from "react-native";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AppProvider, useApp } from "./src/app/AppContext";
import MainNavigator from "./src/screens/MainNavigator";
import RestoreScreen from "./src/screens/RestoreScreen";
import SignInScreen from "./src/screens/SignInScreen";
import WelcomeScreen from "./src/screens/WelcomeScreen";
import { colors } from "./src/ui/theme";

function Root() {
  const { phase } = useApp();
  if (phase === "loading") {
    return <View style={{ flex: 1, backgroundColor: colors.night, alignItems: "center", justifyContent: "center" }}><ActivityIndicator color="#FFFFFF" /></View>;
  }
  const dark = phase === "signin";
  return (
    <>
      <StatusBar style={dark ? "light" : "dark"} />
      {phase === "welcome" ? <WelcomeScreen /> : null}
      {phase === "restore" ? <RestoreScreen /> : null}
      {phase === "signin" ? <SignInScreen /> : null}
      {phase === "main" ? <MainNavigator /> : null}
    </>
  );
}

export default function App() {
  const [fontsLoaded] = useFonts({ Manrope_400Regular, Manrope_500Medium, Manrope_600SemiBold, Manrope_700Bold, Manrope_800ExtraBold });
  if (!fontsLoaded) return <View style={{ flex: 1, backgroundColor: colors.night }} />;
  return (
    <SafeAreaProvider>
      <KeyboardProvider>
        <AppProvider>
          <Root />
        </AppProvider>
      </KeyboardProvider>
    </SafeAreaProvider>
  );
}
