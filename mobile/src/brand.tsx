import Feather from "@expo/vector-icons/Feather";
import { Outfit_400Regular } from "@expo-google-fonts/outfit/400Regular";
import { Outfit_500Medium } from "@expo-google-fonts/outfit/500Medium";
import { Outfit_600SemiBold } from "@expo-google-fonts/outfit/600SemiBold";
import { Image, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { ComponentProps } from "react";

export const fonts = { Outfit: Outfit_400Regular, Medium: Outfit_500Medium, Semi: Outfit_600SemiBold, ...Feather.font };
export const forest = "#13201a", gold = "#f4c63a", paper = "#eef2ef", pale = "#b5c9bf", green = "#0b6b58";
export const light = {
  bg: paper, panel: "#fafcf9", ink: forest, muted: "#566960", line: "#cfdbd2",
  accent: green, wash: "#dbe9e1", bad: "#aa3825", star: "#bc8a00",
};
export const dark: Colours = {
  bg: "#0f1613", panel: "#19251f", ink: "#e4ece7", muted: "#a2b5ac", line: "#2d4036",
  accent: "#79dabe", wash: "#203d33", bad: "#ffa593", star: gold,
};
export type Colours = typeof light;
export type IconName = ComponentProps<typeof Feather>["name"];

export const ui = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  between: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  center: { alignItems: "center", justifyContent: "center" },
  voice: { fontFamily: Platform.OS === "ios" ? "Charter" : "serif" },
  title: { fontFamily: Platform.OS === "ios" ? "Charter" : "serif", fontSize: 35, lineHeight: 41, letterSpacing: -0.8 },
  heading: { fontFamily: Platform.OS === "ios" ? "Charter" : "serif", fontSize: 24, lineHeight: 29, letterSpacing: -0.35 },
  copy: { fontFamily: "Outfit", fontSize: 16, lineHeight: 23 },
  label: { fontFamily: "Medium", fontSize: 16, lineHeight: 22 },
  small: { fontFamily: "Outfit", fontSize: 14, lineHeight: 20 },
  eyebrow: { fontFamily: "Semi", fontSize: 12, lineHeight: 18, letterSpacing: 1.3, textTransform: "uppercase" },
  input: { fontFamily: "Outfit", fontSize: 17, minHeight: 48, paddingHorizontal: 15, paddingVertical: 11, borderRadius: 14, borderWidth: 1 },
  screen: { paddingHorizontal: 22, paddingTop: 24, paddingBottom: 40, gap: 18, width: "100%", maxWidth: 760, alignSelf: "center" },
});

export function Brand({ width = 123 }: { width?: number }) {
  return <Image source={require("../assets/wordmark.png")} accessibilityLabel="Limitful" accessible
    style={{ width, height: width * 164 / 632, marginLeft: -2, marginTop: 3 }} />;
}

export function Star({ size = 38 }: { size?: number }) {
  return <Image source={require("../assets/star.png")} style={{ width: size, height: size }} />;
}

export function Signal({ compact = false }: { compact?: boolean }) {
  return <View accessible={false} style={[ui.center, { height: compact ? 96 : 172, overflow: "hidden" }]}>
    {[0, 1, 2].map(n => {
      const d = (compact ? 58 : 108) * (1 + n * 0.47);
      return <View key={n} style={{ position: "absolute", width: d, height: d, borderRadius: d / 2,
        borderColor: "rgba(118,190,158," + (0.35 - n * 0.10) + ")", borderWidth: 1 }} />;
    })}
    <View style={[ui.row, { gap: 4 }]}>
      {[1, -1].map(direction => <View key={direction} style={[ui.row, { gap: 4, transform: [{ scaleX: direction }] }]}>
        {[4,9,16,10,21,34,14,25,47,59,34,18,28,13,6].map((v, i) =>
          <View key={i} style={{ width: 3, borderRadius: 2, height: compact ? v * 0.6 : v,
            backgroundColor: compact ? "#73ad96" : "#71c5a9", opacity: 0.24 + i * 0.045 }} />)}
        <View style={{ width: compact ? 26 : 47 }} />
      </View>)}
    </View>
    <View style={{ position: "absolute" }}><Star size={compact ? 62 : 106} /></View>
  </View>;
}

export function IconButton({ icon, label, onPress, color, fill, size = 21, disabled }: {
  icon: IconName; label: string; onPress(): void; color: string; fill?: string; size?: number; disabled?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} disabled={disabled}
    style={({pressed}) => [ui.center, { width: 44, height: 44, borderRadius: 22, backgroundColor: fill,
      opacity: disabled ? 0.45 : pressed ? 0.6 : 1 }]}>
    <Feather name={icon} size={size} color={color} />
  </Pressable>;
}

export function Button({ label, onPress, disabled, quiet, colours: c, icon, yellow }: {
  label: string; onPress(): void; disabled?: boolean; quiet?: boolean; colours: Colours; icon?: IconName; yellow?: boolean;
}) {
  const color = quiet ? c.accent : yellow ? forest : paper;
  return <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }}
    style={({pressed}) => [ui.row, ui.center, { minHeight: 52, paddingHorizontal: 16, borderRadius: 28,
      opacity: disabled ? 0.45 : pressed ? 0.75 : 1, backgroundColor: quiet ? c.wash : yellow ? gold : green }]}>
    {icon && <Feather name={icon} size={18} color={color} />}
    <Text style={[ui.label, { color, textAlign: "center", flexShrink: 1 }]}>{label}</Text>
  </Pressable>;
}
