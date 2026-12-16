// Daylight: warm off-white ground, ink text, one cobalt accent. Flat colours only.
export const colors = {
  ground: "#F6F5F2",
  surface: "#FFFFFF",
  field: "#ECEAE5",
  line: "#E2E0DA",
  ink: "#17171A",
  muted: "#5F5E66",
  faint: "#8A8991",
  accent: "#2449D8",
  onAccent: "#FFFFFF",
  accentSoft: "#E3E9FC",
  outMeta: "#C9D4F8",
  danger: "#C2362F",
  online: "#1C7A45",
  night: "#0B1236",
  nightSoft: "#AEB7E0",
  nightDim: "#3A4680",
  avatars: ["#DCE4FB", "#FCE3D3", "#E4F1DF", "#F1E1F4", "#F6EBC8"],
};

export const fonts = {
  regular: "Manrope_400Regular",
  medium: "Manrope_500Medium",
  semibold: "Manrope_600SemiBold",
  bold: "Manrope_700Bold",
  heavy: "Manrope_800ExtraBold",
};

export const radius = { pill: 999, card: 20, bubble: 20, field: 999 };

export function avatarColor(seed = "") {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return colors.avatars[hash % colors.avatars.length];
}

export function formatTime(ms) {
  if (!ms) return "";
  const date = new Date(ms);
  const now = new Date();
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  if (date.toDateString() === now.toDateString()) return time;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  if (now - date < 6 * 864e5) return date.toLocaleDateString([], { weekday: "short" });
  return date.toLocaleDateString([], { day: "numeric", month: "short" });
}

export function lastSeenText(contact) {
  if (!contact) return "";
  if (contact.online) return "online";
  if (!contact.last_seen) return "";
  const date = new Date(contact.last_seen);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const today = new Date().toDateString() === date.toDateString();
  const yesterday = new Date(Date.now() - 864e5).toDateString() === date.toDateString();
  if (today) return `last seen today at ${time}`;
  if (yesterday) return `last seen yesterday at ${time}`;
  return `last seen ${date.toLocaleDateString([], { day: "numeric", month: "short" })} at ${time}`;
}
