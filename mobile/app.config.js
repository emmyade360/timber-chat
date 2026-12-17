// TimbaChat for Android. google-services.json comes from the Firebase project
// (Android app com.timbachat.app); EAS can also supply it as a file env var.
// The EAS project under the account that owns this app.
const EAS_PROJECT_ID = "31b1e39c-fd15-42f8-9bd3-7b233f3dd31d";

export default {
  expo: {
    name: "TimbaChat",
    slug: "timbachat",
    scheme: "timbachat",
    owner: "orion365",
    version: "1.0.12",
    // Over-the-air updates (EAS Update): screen and logic changes reach installed
    // phones without a new APK. The runtime version is a fingerprint of the native
    // code, so an update only goes to APKs it's compatible with; a native change
    // (Kotlin, permissions, a new native library) still needs a build.
    runtimeVersion: { policy: "fingerprint" },
    updates: {
      ...(EAS_PROJECT_ID ? { url: `https://u.expo.dev/${EAS_PROJECT_ID}` } : {}),
      // Open at once with what's on the phone; fetch any update in the background
      // and use it from the next launch. Nothing waits on a slow network.
      checkAutomatically: "ON_LOAD",
      fallbackToCacheTimeout: 0,
    },
    orientation: "portrait",
    icon: "./assets/icon.png",
    userInterfaceStyle: "light",
    ios: { bundleIdentifier: "com.timbachat.app" },
    backgroundColor: "#F6F5F2",
    splash: { image: "./assets/splash-icon.png", resizeMode: "contain", backgroundColor: "#0B1236" },
    android: {
      package: "com.timbachat.app",
      versionCode: 2,
      // Tapping a group invite opens the app: the site's /join/<code> address,
      // and timbachat://join/<code> for links shared as plain text.
      intentFilters: [
        {
          action: "VIEW",
          autoVerify: true,
          data: [{ scheme: "https", host: "timbachat.vercel.app", pathPrefix: "/join" }],
          category: ["BROWSABLE", "DEFAULT"],
        },
        {
          action: "VIEW",
          data: [{ scheme: "timberchat" }],
          category: ["BROWSABLE", "DEFAULT"],
        },
      ],
      googleServicesFile: process.env.GOOGLE_SERVICES_JSON ?? "./google-services.json",
      softwareKeyboardLayoutMode: "resize",
      // Chats live only on this phone. Android backups would copy app data (such as
      // the text kept for message notifications) to the cloud, so there are none;
      // a new phone gets the account back from the recovery phrase instead.
      allowBackup: false,
      adaptiveIcon: {
        backgroundColor: "#2449D8",
        foregroundImage: "./assets/android-icon-foreground.png",
        monochromeImage: "./assets/android-icon-monochrome.png",
      },
      permissions: [
        "android.permission.POST_NOTIFICATIONS",
        "android.permission.RECORD_AUDIO",
        "android.permission.MODIFY_AUDIO_SETTINGS",
        "android.permission.CAMERA",
        "android.permission.WAKE_LOCK",
        "android.permission.VIBRATE",
        // Lets a call ring full screen over the lock screen (modules/incoming-call).
        "android.permission.USE_FULL_SCREEN_INTENT",
        // Lets the app show Android's "run in background?" dialog (Settings, chat list card).
        "android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS",
        // Explore (opt-in): approximate location only, while the app is open.
        "android.permission.ACCESS_COARSE_LOCATION",
      ],
      // Pulled in by libraries; TimbaChat needs none of them.
      blockedPermissions: [
        "android.permission.SYSTEM_ALERT_WINDOW",
        "android.permission.READ_EXTERNAL_STORAGE",
        "android.permission.WRITE_EXTERNAL_STORAGE",
        // Explore needs only a rough area, never a precise or background location.
        "android.permission.ACCESS_FINE_LOCATION",
        "android.permission.ACCESS_BACKGROUND_LOCATION",
      ],
    },
    ...(EAS_PROJECT_ID ? { extra: { eas: { projectId: EAS_PROJECT_ID } } } : {}),
    plugins: [
      ["expo-secure-store", { configureAndroidBackup: false }],
      "expo-sqlite",
      "expo-font",
      ["expo-notifications", { icon: "./assets/notification-icon.png", color: "#2449D8" }],
      "@config-plugins/react-native-webrtc",
      ["expo-location", { isAndroidBackgroundLocationEnabled: false, isAndroidForegroundServiceEnabled: false }],
      ["expo-build-properties", {
        android: {
          // 64-bit ARM covers every Android phone from the last several years and keeps the APK small.
          buildArchs: ["arm64-v8a"],
          enableMinifyInReleaseBuilds: true,
          enableShrinkResourcesInReleaseBuilds: true,
          extraProguardRules: "-keep class com.zxcpoiu.incallmanager.** { *; }",
        },
      }],
    ],
  },
};
