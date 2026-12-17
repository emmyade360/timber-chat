import Svg, { Circle, Path, Rect } from "react-native-svg";
import { shownStatus } from "../services/prefs";

// Stroke icons on a 24-unit grid, matching the design mockups.
const shapes = {
  search: [["c", 11, 11, 7], ["p", "M20 20l-3.5-3.5"]],
  gear: [["c", 12, 12, 3], ["p", "M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"]],
  back: [["p", "M15 5l-7 7 7 7"]],
  phone: [["p", "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"]],
  video: [["r", 3, 6, 13, 12], ["p", "M16 10l5-3v10l-5-3z"]],
  send: [["p", "M4 12l16-8-6 16-2-7z"]],
  chats: [["p", "M4 5h16v11H9l-5 4z"]],
  people: [["c", 9, 8, 3.5], ["p", "M3 20a6 6 0 0 1 12 0M16 4.5a3.5 3.5 0 0 1 0 7M21 20a6 6 0 0 0-4-5.6"]],
  lock: [["r", 5, 11, 14, 9], ["p", "M8 11V8a4 4 0 0 1 8 0v3"]],
  key: [["c", 8, 14, 4], ["p", "M11 11l9-9M17 5l2 2M15 7l2 2"]],
  plus: [["p", "M12 5v14M5 12h14"]],
  download: [["p", "M12 3v12M7 10l5 5 5-5M5 21h14"]],
  check: [["p", "M5 12.5l4.5 4.5L19 7"]],
  close: [["p", "M6 6l12 12M18 6L6 18"]],
  clock: [["c", 12, 12, 8], ["p", "M12 8v4l3 2"]],
  chevron: [["p", "M9 5l7 7-7 7"]],
  reply: [["p", "M9 7L4 12l5 5M4 12h9a7 7 0 0 1 7 7v1"]],
  forward: [["p", "M15 7l5 5-5 5M20 12h-9a7 7 0 0 0-7 7v1"]],
  star: [["p", "M12 3.5l2.6 5.6 6 .8-4.4 4.2 1.1 6.1-5.3-2.9-5.3 2.9 1.1-6.1L3.4 9.9l6-.8z"]],
  copy: [["r", 9, 9, 11, 11], ["p", "M5 15H4V4h11v1"]],
  smile: [["c", 12, 12, 9], ["p", "M8.5 14a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01"]],
  timer: [["c", 12, 13, 8], ["p", "M12 9v4M9 2h6M18.5 6.5l1.5-1.5"]],
  hangup: [["p", "M3 14c5-4 13-4 18 0l-2 3-4-1v-2a9 9 0 0 0-6 0v2l-4 1z"]],
  mic: [["r", 9, 3, 6, 11], ["p", "M5 11a7 7 0 0 0 14 0M12 18v3"]],
  micOff: [["p", "M3 3l18 18M9 9v2a3 3 0 0 0 5.1 2.1M15 10V6a3 3 0 0 0-5.7-1.3M5 11a7 7 0 0 0 11.6 5.3M19 11a7 7 0 0 1-.6 2.9M12 18v3"]],
  speaker: [["p", "M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"]],
  flip: [["p", "M4 7h11l-3-3M20 17H9l3 3"]],
  minimize: [["p", "M6 9l6 6 6-6"]],
  swap: [["p", "M7 4L4 7l3 3M4 7h12a4 4 0 0 1 4 4M17 20l3-3-3-3M20 17H8a4 4 0 0 1-4-4"]],
  compass: [["c", 12, 12, 9], ["p", "M15.5 8.5l-2 5-5 2 2-5z"]],
  user: [["c", 12, 8, 4], ["p", "M4 21a8 8 0 0 1 16 0"]],
  userPlus: [["c", 10, 8, 4], ["p", "M3 21a7 7 0 0 1 14 0M19 8v6M16 11h6"]],
  bell: [["p", "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"]],
  shield: [["p", "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"]],
  battery: [["r", 3, 7, 16, 10], ["p", "M21 11v2M7 10v4M11 10v4"]],
  power: [["p", "M12 3v8M7 6a7 7 0 1 0 10 0"]],
  pin: [["p", "M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z"], ["c", 12, 9, 2.5]],
  camera: [["r", 3, 7, 18, 13], ["p", "M8 7l2-3h4l2 3"], ["c", 12, 13.5, 3.5]],
  eye: [["p", "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"], ["c", 12, 12, 3]],
  receipts: [["p", "M2 12.5l4 4L14 8M10 16.5L19 8"]],
  edit: [["p", "M4 20h4L19 9l-4-4L4 16zM13 7l4 4"]],
  refresh: [["p", "M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"]],
  logout: [["p", "M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"]],
  trash: [["p", "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"]],
  ring: [["p", "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4M3 7a9 9 0 0 1 3-4M21 7a9 9 0 0 0-3-4"]],
  videoOff: [["p", "M3 3l18 18M16 10l5-3v10l-2.5-1.5M14 14v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h1"]],
};

export default function Icon({ name, size = 22, color = "#17171A", strokeWidth = 1.9 }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      {shapes[name].map(([kind, ...a], i) =>
        kind === "c" ? <Circle key={i} cx={a[0]} cy={a[1]} r={a[2]} />
          : kind === "r" ? <Rect key={i} x={a[0]} y={a[1]} width={a[2]} height={a[3]} rx={2} />
          : <Path key={i} d={a[0]} />,
      )}
    </Svg>
  );
}

/** One tick = the server has it; two = they read it; a clock = still on this phone. */
export function Ticks({ status: stored, color, readColor }) {
  const status = shownStatus(stored);
  if (status === "sending") return <Icon name="clock" size={14} color={color} strokeWidth={2} />;
  const read = status === "read";
  return (
    <Svg width={18} height={14} viewBox="0 0 22 22" fill="none" stroke={read ? readColor : color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"
      accessibilityLabel={read ? "Read" : "Sent"}>
      <Path d="M2 12.5l4 4L14 8" />
      {read ? <Path d="M10 16.5l1 0L19 8" /> : null}
    </Svg>
  );
}
