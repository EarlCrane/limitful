import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import Feather from "@expo/vector-icons/Feather";
import type { Clip } from "./library";
import { renderAudio } from "./media";
import { forest, gold, IconButton, pale, paper, ui } from "./brand";
import { clock, elapsed } from "./dates";

export function Player({ clip, autoplay }: { clip: Clip; autoplay: boolean }) {
  const player = useAudioPlayer();
  const state = useAudioPlayerStatus(player);
  const [error, setError] = useState("");
  const [peaks, setPeaks] = useState<number[]>([]);
  const [width, setWidth] = useState(1);
  useEffect(() => {
    let active = true;
    let file: Awaited<ReturnType<typeof renderAudio>> | undefined;
    (async () => {
      await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: "doNotMix" });
      file = await renderAudio(clip.id, "play", setPeaks);
      if (active) {
        player.replace({ uri: file.uri });
        player.setActiveForLockScreen(true, { title: clip.title || "Recording at " + clock(clip.start), artist: "Limitful" },
          { showSeekForward: true, showSeekBackward: true });
        if (autoplay) player.play();
      } else if (file.exists) file.delete();
    })().catch(e => setError(String(e)));
    return () => {
      active = false;
      if (file?.exists) file.delete();
    };
  }, [clip.id, player, autoplay]);
  const duration = state.duration || clip.duration / 1000;
  const now = state.currentTime || 0;
  const jump = (seconds: number) => player.seekTo(Math.min(duration, Math.max(0, seconds))).catch(e => setError(String(e)));
  const toggle = async () => {
    if (state.playing) return player.pause();
    if (now >= duration - 0.05) await jump(0);
    player.play();
  };
  if (error) return <Text style={[ui.copy, {color: paper}]}>{error}</Text>;
  return <View style={{ gap: 6 }}>
    <Pressable accessibilityRole="adjustable" accessibilityLabel="Playback position"
      accessibilityValue={{ min: 0, max: Math.ceil(duration), now: Math.round(now), text: elapsed(now) }}
      accessibilityActions={[{name: "increment"}, {name: "decrement"}]}
      onAccessibilityAction={e => jump(now + (e.nativeEvent.actionName === "increment" ? 10 : -10))}
      onLayout={e => setWidth(e.nativeEvent.layout.width)} disabled={!state.isLoaded}
      onPress={e => jump(duration * e.nativeEvent.locationX / width)}
      style={{ height: 74, justifyContent: "center" }}>
      <View pointerEvents="none" style={[ui.between, { gap: 0 }]}>
        {peaks.map((peak, i) => <View key={i} style={{ width: Math.min(4, width / 110), borderRadius: 2,
          height: 4 + 62 * peak, backgroundColor: i / peaks.length <= now / duration ? gold : "#75ac97" }} />)}
      </View>
    </Pressable>
    <View style={ui.between}>
      <Text style={[ui.small, {color: gold}]}>{elapsed(now)}</Text>
      <Text style={[ui.small, {color: pale}]}>{elapsed(duration)}</Text>
    </View>
    <View style={[ui.row, { justifyContent: "center", gap: 22 }]}>
      <IconButton disabled={!state.isLoaded} label="Back 10 seconds" icon="rotate-ccw" color={paper} onPress={() => jump(now - 10)} />
      <Pressable accessibilityRole="button" accessibilityLabel={state.playing ? "Pause" : "Play"} disabled={!state.isLoaded}
        onPress={() => toggle().catch(e => setError(String(e)))}
        style={({pressed}) => [ui.center, { width: 62, height: 62, borderRadius: 31, backgroundColor: gold, opacity: pressed ? 0.7 : 1 }]}>
        {state.isLoaded ? <Feather name={state.playing ? "pause" : "play"} size={26} color={forest} /> : <ActivityIndicator color={forest} />}
      </Pressable>
      <IconButton disabled={!state.isLoaded} label="Forward 10 seconds" icon="rotate-cw" color={paper} onPress={() => jump(now + 10)} />
    </View>
  </View>;
}
