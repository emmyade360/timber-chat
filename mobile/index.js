// The polyfills must load before anything that touches crypto.
import "./src/polyfills";
import { registerRootComponent } from "expo";
import { AppRegistry } from "react-native";
import App from "./App";
import { backgroundTasks } from "./src/services/background";

// Run by the native module with the app closed (modules/incoming-call: TimbaTaskService).
AppRegistry.registerHeadlessTask("TimbaMessage", () => backgroundTasks.message);
AppRegistry.registerHeadlessTask("TimbaReply", () => backgroundTasks.reply);
AppRegistry.registerHeadlessTask("TimbaRead", () => backgroundTasks.read);
AppRegistry.registerHeadlessTask("TimbaRinging", () => backgroundTasks.ringing);

registerRootComponent(App);
