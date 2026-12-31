import Feather from "@expo/vector-icons/Feather";
import { Outfit_400Regular } from "@expo-google-fonts/outfit/400Regular";
import { Outfit_500Medium } from "@expo-google-fonts/outfit/500Medium";
import { Outfit_600SemiBold } from "@expo-google-fonts/outfit/600SemiBold";
import { type ReactNode, type ComponentProps, useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Image, Platform, Pressable, StyleSheet, Switch, Text, View, type ViewStyle } from "react-native";
import Svg, { Circle, G, Path, Rect } from "react-native-svg";

export const fonts = { Outfit: Outfit_400Regular, Medium: Outfit_500Medium, Semi: Outfit_600SemiBold, ...Feather.font };
export const forest = "#13201a", gold = "#f4c63a", paper = "#eef2ef", pale = "#b5c9bf", green = "#0b6b58";
/** On forest, whatever the phone's appearance: raised, a button on it, a line, connected, a warning. */
export const raised = "#1b2b23", knob = "#253a30", seam = "#3a5246", alive = "#7ce3bb", alarm = "#ffa593", ash = "#8fa398";

export const light = {
  bg: paper, panel: "#fafcf9", ink: forest, muted: "#566960", line: "#cfdbd2",
  accent: green, wash: "#dbe9e1", washLine: "#bcd2c6", bad: "#aa3825", mark: "#fbeebb", dock: forest, off: "#a9bbb1", box: "#7d9488",
};
export type Colours = typeof light;
export const dark: Colours = {
  bg: "#0f1613", panel: "#141d18", ink: "#e4ece7", muted: "#a2b5ac", line: "#2d4036",
  accent: "#79dabe", wash: "#203d33", washLine: "#34564a", bad: "#ffa593", mark: "#463c14", dock: "#223229", off: "#4a5f54", box: "#7d9488",
};
export type IconName = ComponentProps<typeof Feather>["name"];

const voice = Platform.OS === "ios" ? "Charter" : "serif";
export const ui = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  between: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  center: { alignItems: "center", justifyContent: "center" },
  voice: { fontFamily: voice },
  title: { fontFamily: voice, fontSize: 34, lineHeight: 40, letterSpacing: -0.34 },
  heading: { fontFamily: voice, fontSize: 21, lineHeight: 26, letterSpacing: -0.2 },
  said: { fontFamily: voice, fontSize: 20, lineHeight: 28, letterSpacing: -0.2 },
  copy: { fontFamily: "Outfit", fontSize: 17, lineHeight: 25 },
  label: { fontFamily: "Medium", fontSize: 17, lineHeight: 22 },
  small: { fontFamily: "Outfit", fontSize: 15, lineHeight: 21 },
  section: { fontFamily: "Medium", fontSize: 15, lineHeight: 20 },
  tiny: { fontFamily: "Outfit", fontSize: 14, lineHeight: 18 },
  input: { fontFamily: "Outfit", fontSize: 17, minHeight: 52, paddingHorizontal: 16, paddingVertical: 11, borderRadius: 18, borderWidth: 1 },
  /** Phones use the full width. A tablet keeps lines short enough to read. */
  page: { width: "100%", maxWidth: 720, alignSelf: "center" },
});

export function Brand({ width = 123 }: { width?: number }) {
  return <Image source={require("../assets/wordmark.png")} accessibilityLabel="Limitful" accessible
    style={{ width, height: width * 164 / 632, marginLeft: -2 }} />;
}

const petal = "M -2.73 0 L -6.72 -35.28 A 6.72 6.72 0 0 1 6.72 -35.28 L 2.73 0 Z";
/** The asterisk, drawn about the middle of what holds it, `scale` of 86 across. */
function Petals({ colour, scale }: { colour: string; scale: number }) {
  return <G scale={scale} fill={colour}>
    {[0, 60, 120, 180, 240, 300].map((turn) => <Path key={turn} d={petal} rotation={turn} />)}
    <Circle r={4.41} />
  </G>;
}
export function Star({ size = 24, colour = gold }: { size?: number; colour?: string }) {
  return <Svg width={size} height={size} viewBox="-43 -43 86 86" accessible={false}><Petals colour={colour} scale={1} /></Svg>;
}

/** The asterisk inside a ring that fills as far as `share`. */
export function Ring({ size, share, colour, star = gold, thick, track = "#2f463b" }: {
  size: number; share: number; colour?: string; star?: string; thick: number; track?: string;
}) {
  const r = (size - thick) / 2, round = 2 * Math.PI * r;
  return <Svg width={size} height={size} viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`} accessible={false}>
    <Circle r={r} fill="none" stroke={track} strokeWidth={thick} />
    {!!colour && share > 0 && <Circle r={r} fill="none" stroke={colour} strokeWidth={thick} strokeLinecap="round"
      strokeDasharray={`${round * Math.min(1, share)} ${round}`} rotation={-90} />}
    <Petals colour={star} scale={size / 172} />
  </Svg>;
}

/** Pause and play, solid, as Feather has them only in outline. */
export function Solid({ name, size, colour }: { name: "pause" | "play"; size: number; colour: string }) {
  return <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
    {name === "pause" ? <G fill={colour}><Rect x={6} y={4.5} width={4} height={15} rx={1.4} /><Rect x={14} y={4.5} width={4} height={15} rx={1.4} /></G>
      : <Path d="M7 4.6v14.8a1 1 0 0 0 1.53.85l11.6-7.4a1 1 0 0 0 0-1.7L8.53 3.75A1 1 0 0 0 7 4.6z" fill={colour} />}
  </Svg>;
}

/** Sound leaving the pendant on both sides, on the first screen. */
export function Signal({ height = 300 }: { height?: number }) {
  const bars = [5, 9, 16, 10, 22, 34, 14, 26, 48, 60, 36, 18, 30, 14, 24, 40, 20, 12, 8, 5];
  return <Svg width="100%" height={height} viewBox="-195 -150 390 300" accessible={false}>
    {[62, 96, 132].map((r, i) => <Circle key={r} r={r} fill="none" stroke="#76be9e" strokeOpacity={[0.4, 0.24, 0.13][i]} />)}
    {bars.flatMap((tall, i) => [1, -1].map((side) => <Rect key={side + "/" + i} x={side * (76 + i * 6) - 1.5} y={-tall / 2} width={3} height={tall}
      rx={1.5} fill="#71c5a9" fillOpacity={Math.max(0.15, 0.85 - i * 0.04)} />))}
    <Petals colour={gold} scale={1.25} />
  </Svg>;
}

export function IconButton({ icon, label, onPress, color, fill, size = 20, across = 44, disabled }: {
  icon: IconName; label: string; onPress(): void; color: string; fill?: string; size?: number; across?: number; disabled?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} onPress={onPress} disabled={disabled}
    hitSlop={across < 44 ? (44 - across) / 2 : undefined}
    style={({ pressed }) => [ui.center, { width: across, height: across, borderRadius: across / 2, backgroundColor: fill,
      opacity: disabled ? 0.45 : pressed ? 0.6 : 1 }]}>
    <Feather name={icon} size={size} color={color} />
  </Pressable>;
}

export function Button({ label, onPress, disabled, colours: c, icon, look = "green", busy }: {
  label: string; onPress(): void; disabled?: boolean; colours: Colours; icon?: IconName; look?: "green" | "gold" | "ink" | "quiet" | "bare"; busy?: boolean;
}) {
  const [fill, color] = look === "gold" ? [gold, forest] : look === "ink" ? [c.ink, c.bg] : look === "quiet" ? [c.wash, c.accent] : look === "bare" ? ["transparent", paper] : [green, paper];
  return <Pressable onPress={onPress} disabled={disabled || busy} accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy }}
    style={({ pressed }) => [ui.row, ui.center, { minHeight: look === "bare" ? 48 : 54, paddingHorizontal: 18, paddingVertical: 8, borderRadius: 27,
      opacity: disabled || busy ? 0.55 : pressed ? 0.75 : 1, backgroundColor: fill }]}>
    {icon && <Feather name={icon} size={18} color={color} />}
    <Text style={[ui.label, { color, textAlign: "center", flexShrink: 1 }]}>{label}</Text>
  </Pressable>;
}

/** A titled group of rows, as on Settings and Web app. */
export function Card({ title, colours: c, children }: { title?: string; colours: Colours; children: ReactNode }) {
  return <View style={{ gap: 8 }}>
    {!!title && <Text accessibilityRole="header" style={[ui.section, { color: c.muted }]}>{title}</Text>}
    <View style={{ backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 20, overflow: "hidden" }}>{children}</View>
  </View>;
}

export function Row({ icon, title, detail, colours: c, last, onPress, value, on, change, disabled, bad, link }: {
  icon?: IconName; title: string; detail?: string; colours: Colours; last?: boolean; disabled?: boolean; bad?: boolean; link?: boolean;
  onPress?(): void; value?: string; on?: boolean; change?(on: boolean): void;
}) {
  const inside = <>
    {icon && <Feather name={icon} size={20} color={bad ? c.bad : c.accent} />}
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={[ui.label, { color: bad ? c.bad : c.ink }]}>{title}</Text>
      {!!detail && <Text style={[ui.small, { color: c.muted }]}>{detail}</Text>}
    </View>
    {!!value && <Text style={[ui.section, { color: c.accent, flexShrink: 1, textAlign: "right" }]}>{value}</Text>}
    {change && <Switch accessibilityLabel={title} accessibilityHint={detail} value={!!on} onValueChange={change} disabled={disabled}
      trackColor={{ true: green, false: c.off }} thumbColor="#ffffff" ios_backgroundColor={c.off} />}
    {onPress && <Feather name={link ? "external-link" : "chevron-right"} size={link ? 17 : 19} color={c.muted} />}
  </>;
  const style: ViewStyle = { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, paddingVertical: 13, minHeight: 50,
    borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line };
  return onPress ? <Pressable accessibilityRole={link ? "link" : "button"} accessibilityLabel={[title, detail, value].filter(Boolean).join(", ")} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [style, { opacity: disabled ? 0.45 : pressed ? 0.6 : 1 }]}>{inside}</Pressable> : <View style={style}>{inside}</View>;
}

/** A page over the others, arriving from the side or from below. */
export function Over({ from, colour, children }: { from: "right" | "bottom"; colour: string; children: ReactNode }) {
  const [at] = useState(() => new Animated.Value(1));
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().catch(() => false).then((still) =>
      Animated.timing(at, { toValue: 0, duration: still ? 0 : 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start());
  }, [at]);
  const move = at.interpolate({ inputRange: [0, 1], outputRange: [0, from === "right" ? 90 : 160] });
  return <Animated.View accessibilityViewIsModal style={[StyleSheet.absoluteFill, { backgroundColor: colour,
    opacity: at.interpolate({ inputRange: [0, 0.7, 1], outputRange: [1, 0.9, 0] }),
    transform: [from === "right" ? { translateX: move } : { translateY: move }] }]}>{children}</Animated.View>;
}

/** The top of a page over the others: the way back, its name, and one thing to do. */
export function Top({ back, title, right, colours: c, icon = "arrow-left", label = "Back", onForest }: {
  back(): void; title?: string; right?: ReactNode; colours: Colours; icon?: IconName; label?: string; onForest?: boolean;
}) {
  return <View style={[ui.between, ui.page, { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 10 }]}>
    <IconButton icon={icon} label={label} color={onForest ? paper : c.ink} fill={onForest ? knob : c.wash} onPress={back} />
    {!!title && <Text accessibilityRole="header" style={[ui.label, { color: onForest ? paper : c.ink }]}>{title}</Text>}
    {right ?? <View style={{ width: 44 }} />}
  </View>;
}
