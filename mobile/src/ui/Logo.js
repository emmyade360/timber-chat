import Svg, { Circle, G, Line, Path, Rect } from "react-native-svg";

// The constellation tree: a bright star on top, five star-dots, branch lines, trunk.
export const TREE = {
  apex: [60, 22],
  nodes: [[43, 50], [77, 50], [27, 79], [60, 79], [93, 79]],
  lines: [[[60, 22], [43, 50]], [[60, 22], [77, 50]], [[43, 50], [27, 79]], [[77, 50], [93, 79]], [[43, 50], [60, 79]], [[77, 50], [60, 79]], [[27, 79], [60, 79]], [[60, 79], [93, 79]]],
};

/** A four-point star path centred on (cx, cy). */
export function starPath(cx, cy, r) {
  const w = r * 0.16;
  return `M${cx} ${cy - r} C${cx + w} ${cy - w} ${cx + w} ${cy - w} ${cx + r} ${cy} C${cx + w} ${cy + w} ${cx + w} ${cy + w} ${cx} ${cy + r} C${cx - w} ${cy + w} ${cx - w} ${cy + w} ${cx - r} ${cy} C${cx - w} ${cy - w} ${cx - w} ${cy - w} ${cx} ${cy - r}Z`;
}

export default function Logo({ size = 72, color = "#2449D8", background = null, label = "TimberChat" }) {
  const scale = background ? 0.76 : 1;
  return (
    <Svg width={size} height={size} viewBox="0 0 120 120" accessibilityLabel={label}>
      {background ? <Rect width={120} height={120} rx={27} fill={background} /> : null}
      <G transform={`translate(60 60) scale(${scale}) translate(-60 -57.5)`}>
        {TREE.lines.map(([a, b], i) => (
          <Line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={color} strokeWidth={6} strokeLinecap="round" />
        ))}
        <Rect x={55} y={79} width={10} height={31} rx={5} fill={color} />
        {TREE.nodes.map(([x, y], i) => <Circle key={i} cx={x} cy={y} r={7.5} fill={color} />)}
        <Path d={starPath(60, 22, 17)} fill={color} />
      </G>
    </Svg>
  );
}
