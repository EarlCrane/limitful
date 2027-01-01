// Stand-ins for the small native modules the app uses.
import { useEffect, useState } from "react";
import { View } from "react-native";

// expo-font and the Outfit files: the page loads the fonts itself.
export const useFonts = () => [true, null];
export const Outfit_400Regular = 0, Outfit_500Medium = 0, Outfit_600SemiBold = 0;

// expo-status-bar and react-native-webview: the stage draws the status bar, and films the web client itself.
export const StatusBar = () => null;
export const WebView = () => null;

// react-native-safe-area-context: the notch and the home bar of the drawn phone.
const TOP = 58, BOTTOM = 24;
export const SafeAreaProvider = ({ children }: any) => <View style={{ flex: 1 }}>{children}</View>;
export const SafeAreaView = ({ edges = ["top", "bottom"], style, children }: any) =>
  <View style={[style, edges.includes("top") && { paddingTop: TOP }, edges.includes("bottom") && { paddingBottom: BOTTOM }]}>{children}</View>;
export const useSafeAreaInsets = () => ({ top: TOP, bottom: BOTTOM, left: 0, right: 0 });

// expo-secure-store
const kept = new Map<string, string>();
export const AFTER_FIRST_UNLOCK = 0;
export const getItemAsync = async (key: string) => kept.get(key) ?? null;
export const setItemAsync = async (key: string, value: string) => void kept.set(key, value);
export const deleteItemAsync = async (key: string) => void kept.delete(key);

// expo-file-system
export const Paths = { availableDiskSpace: 64 * 1024 ** 3, cache: "", document: "" };
export class File { exists = false; size = 0; uri = ""; delete() {} }
export class Directory { exists = false; delete() {} list() { return []; } }

// expo, expo-constants and expo-sharing: no native modules, so nothing that is Android's alone is shown.
export const requireOptionalNativeModule = () => null;
export const isAvailableAsync = async () => false;
export const shareAsync = async () => {};
export default { expoConfig: { version: "1.0.0" } };

// expo-audio: a player that keeps time and makes no sound. The driver lays the recording over the video.
class Quiet {
  duration = 0; at = 0; since = 0; playing = false; isLoaded = false;
  get currentTime() { return Math.min(this.duration, this.at + (this.playing ? (Date.now() - this.since) / 1000 : 0)); }
  replace({ uri }: { uri: string }) { this.duration = Number(uri.split("#")[1]); this.at = 0; this.isLoaded = true; }
  play() { this.since = Date.now(); this.playing = true; }
  pause() { this.at = this.currentTime; this.playing = false; }
  async seekTo(to: number) { this.at = to; this.since = Date.now(); }
  setActiveForLockScreen() {}
  clearLockScreenControls() {}
  setPlaybackRate() {}
}
export const setAudioModeAsync = async () => {};
export const useAudioPlayer = () => useState(() => new Quiet())[0];
export function useAudioPlayerStatus(player: Quiet) {
  const [, tick] = useState(0);
  useEffect(() => { const timer = setInterval(() => tick((n) => n + 1), 60); return () => clearInterval(timer); }, []);
  return { playing: player.playing, currentTime: player.currentTime, duration: player.duration, isLoaded: player.isLoaded,
    didJustFinish: player.isLoaded && player.playing && player.currentTime >= player.duration };
}

// src/alerts.ts
export const allow = async () => true;
export const synced = async () => {};
export const off = async () => {};
export const resumeAt = async () => {};
