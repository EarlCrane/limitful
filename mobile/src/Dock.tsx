/** The bar above the tabs: whether the pendant is connected, and the one thing most worth doing about it. */

import Feather from "@expo/vector-icons/Feather";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { alarm, alive, ash, type Colours, forest, gold, IconButton, knob, pale, paper, Ring, Solid, ui } from "./brand";
import { elapsed } from "./dates";
import type { Playback } from "./playback";
import type { Dock as State } from "./words";

export const ringColour = { green: alive, gold, red: alarm, grey: "#5f7a6c", none: undefined };

/** Lit while the pendant is connected. */
export function Light({ on }: { on: boolean }) {
  return <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: on ? alive : ash }} />;
}

const bar = { flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 22, paddingLeft: 10, paddingRight: 12, paddingVertical: 10, minHeight: 64 } as const;

function Words({ title, detail, ink, faint, light }: { title: string; detail: string; ink: string; faint: string; light?: boolean }) {
  return <View style={{ flex: 1, gap: 2 }}>
    <View style={[ui.row, { gap: 7 }]}>
      {light !== undefined && <Light on={light} />}
      <Text numberOfLines={1} style={{ fontFamily: "Semi", fontSize: 16, lineHeight: 20, color: ink, flexShrink: 1 }}>{title}</Text>
    </View>
    {!!detail && <Text numberOfLines={1} style={[ui.tiny, { color: faint }]}>{detail}</Text>}
  </View>;
}

export function Dock({ state, colours: c, connecting, act, open, playback, openTalk }: {
  state: State; colours: Colours; connecting: boolean; playback: Playback;
  act(action: NonNullable<State["action"]>): void; open(): void; openTalk(): void;
}) {
  const { tone, title, detail, action, ring } = state;
  const press = (pressed: boolean) => ({ opacity: pressed ? 0.85 : 1 });

  // Not connected outranks what is playing: it is the one thing that must not be missed.
  if (tone === "off" || tone === "sample") {
    const label = tone === "sample" ? "Set up" : connecting ? "Connecting" : "Connect";
    return <View style={[bar, { backgroundColor: gold }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Pendant. ${title}. ${detail}`} onPress={open}
        style={({ pressed }) => [ui.row, { flex: 1, gap: 12 }, press(pressed)]}>
        <View style={[ui.center, { width: 44, height: 44, borderRadius: 22, backgroundColor: forest }]}>
          <Feather name="bluetooth" size={20} color={gold} />
        </View>
        <Words title={title} detail={detail} ink={forest} faint="#3b3410" />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ busy: connecting }} disabled={connecting} onPress={() => act(action!)}
        style={({ pressed }) => [ui.row, { gap: 8, minHeight: 44, paddingHorizontal: 16, borderRadius: 22, backgroundColor: forest }, press(pressed)]}>
        {connecting && <ActivityIndicator size="small" color={paper} />}
        <Text style={{ fontFamily: "Semi", fontSize: 15, lineHeight: 20, color: paper }}>{label}</Text>
      </Pressable>
    </View>;
  }

  if (playback.talk) {
    return <View style={[bar, { backgroundColor: c.dock }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Open ${playback.talk.title}`} onPress={openTalk}
        style={({ pressed }) => [ui.row, { flex: 1, gap: 12 }, press(pressed)]}>
        <View style={[ui.center, { width: 44, height: 44, borderRadius: 22, backgroundColor: knob }]}><Feather name="volume-2" size={20} color={gold} /></View>
        <Words title={playback.talk.title} ink={paper} faint={pale}
          detail={`${tone === "on" ? "Pendant connected" : "Looking for the pendant"}, ${elapsed(playback.at)} of ${elapsed(playback.duration)}`} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={playback.playing ? "Pause playback" : "Play"} onPress={playback.toggle}
        style={({ pressed }) => [ui.center, { width: 44, height: 44, borderRadius: 22, backgroundColor: knob }, press(pressed)]}>
        <Solid name={playback.playing ? "pause" : "play"} size={19} colour={paper} />
      </Pressable>
      {!playback.playing && <IconButton icon="x" label="Stop playback" color={pale} across={28} size={18} onPress={playback.close} />}
    </View>;
  }

  const grey = action === "resume" || action === "cancel" || tone === "looking";
  return <View style={[bar, { backgroundColor: c.dock }]}>
    <Pressable accessibilityRole="button" accessibilityLabel={`Pendant. ${title}. ${detail}`} onPress={open}
      style={({ pressed }) => [ui.row, { flex: 1, gap: 12 }, press(pressed)]}>
      <Ring size={44} thick={3} share={ring.share} colour={ringColour[ring.colour]} star={grey ? ash : gold} />
      <Words title={title} detail={detail} ink={paper} faint={pale} light={tone === "on"} />
    </Pressable>
    {action === "cancel" ? <IconButton icon="x" label="Keep recording" color={paper} fill={knob} onPress={() => act(action)} />
      : action === "sync" ? <IconButton icon="refresh-cw" label="Sync now" color={paper} fill={knob} onPress={() => act(action)} />
      : action ? <Pressable accessibilityRole="button" accessibilityLabel={action === "resume" ? "Resume recording" : "Pause recording"} onPress={() => act(action)}
        style={({ pressed }) => [ui.center, { width: 44, height: 44, borderRadius: 22, backgroundColor: action === "resume" ? gold : knob }, press(pressed)]}>
        <Solid name={action === "resume" ? "play" : "pause"} size={19} colour={action === "resume" ? forest : paper} />
      </Pressable> : tone === "looking" ? <View style={[ui.center, { width: 44, height: 44 }]}><ActivityIndicator color={pale} /></View> : null}
  </View>;
}
