// TimbaChat for Android. google-services.json comes from the Firebase project
// (Android app com.timbachat.app); EAS can also supply it as a file env var.
// After `npx eas-cli init`, put the printed project id in EAS_PROJECT_ID below.
const EAS_PROJECT_ID = process.env.EAS_PROJECT_ID || undefined;

export default {
  expo: {
    name: "TimbaChat",
    slug: "timbachat",
    version: "1.0.0",
    orientation: "portrait",
    icon: "./assets/icon.png",
    userInterfaceStyle: "light",
    backgroundColor: "#F6F5F2",
    splash: { image: "./assets/splash-icon.png", resizeMode: "contain", backgroundColor: "#0B1236" },
    android: {
      package: "com.timbachat.app",
      googleServicesFile: process.env.GOOGLE_SERVICES_JSON ?? "./google-services.json",
      softwareKeyboardLayoutMode: "resize",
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
      ],
      // Pulled in by libraries; TimbaChat needs none of them.
      blockedPermissions: [
        "android.permission.SYSTEM_ALERT_WINDOW",
        "android.permission.READ_EXTERNAL_STORAGE",
        "android.permission.WRITE_EXTERNAL_STORAGE",
      ],
    },
    extra: EAS_PROJECT_ID ? { eas: { projectId: EAS_PROJECT_ID } } : {},
    plugins: [
      "expo-secure-store",
      "expo-sqlite",
      "expo-font",
      ["expo-notifications", { icon: "./assets/notification-icon.png", color: "#2449D8" }],
      "@config-plugins/react-native-webrtc",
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
