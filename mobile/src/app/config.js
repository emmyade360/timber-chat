// Where the relay lives. Shared by the app and its background tasks.
export const API_URL = (process.env.EXPO_PUBLIC_API_URL || "https://timber-chat.onrender.com").replace(/\/$/, "");
export const WS_URL = API_URL.replace(/^http/, "ws") + "/ws";
