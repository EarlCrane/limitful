/** Everything the phone can do with the pendant, on one page. */

import Feather from "@expo/vector-icons/Feather";
import { type ComponentRef, type ReactNode, useRef, useState } from "react";
import { ActivityIndicator, Linking, PanResponder, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { alive, ash, type Colours, forest, gold, IconButton, type IconName, knob, pale, paper, raised, Ring, seam, Solid, Star, Top, ui } from "./brand";
import { clock, span } from "./dates";
import { ringColour } from "./Dock";
import type { Status } from "./engine";
import { cancelPause, setLight, setResumeAt } from "./service";
import type { Saved } from "./settings";
import { ago, audioLength, computerWords, type Dock, thisEvening } from "./words";

export const HELP = "https://github.com/andreibondarev/limitful/blob/main/docs/guide.md#when-the-pendant-does-not-connect";

export function Station({ name, detail, children }: { name: string; detail: string; children: ReactNode }) {
  return <View accessible accessibilityLabel={`${name}: ${detail}`} style={{ alignItems: "center", gap: 8, width: 98 }}>
    <View style={[ui.center, { width: 44, height: 44, borderRadius: 22, backgroundColor: knob }]}>{children}</View>
    <View style={{ alignItems: "center", gap: 1 }}>
      <Text style={[ui.section, { color: paper, textAlign: "center" }]}>{name}</Text>
      <Text style={[ui.tiny, { color: pale, textAlign: "center" }]}>{detail}</Text>
    </View>
  </View>;
}
export const Way = ({ open }: { open: boolean }) =>
  <View style={{ flex: 1, height: 2, borderRadius: 1, marginTop: 21, backgroundColor: open ? alive : seam }} />;

function Note({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: "row", gap: 12, paddingHorizontal: 16, paddingVertical: 14, borderRadius: 22, backgroundColor: raised }}>
    <Feather name="info" size={19} color={gold} style={{ marginTop: 1 }} />
    <View style={{ flex: 1, gap: 6 }}>{children}</View>
  </View>;
}
const Said = ({ children }: { children: ReactNode }) => <Text style={[ui.small, { color: pale }]}>{children}</Text>;
const Link = ({ label, onPress }: { label: string; onPress(): void }) =>
  <Pressable accessibilityRole="button" onPress={onPress} hitSlop={10}><Text style={[ui.section, { color: gold }]}>{label}</Text></Pressable>;

function Control({ label, onPress, disabled, children, big }: { label: string; onPress(): void; disabled?: boolean; children: ReactNode; big?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ alignItems: "center", gap: 8, width: 104, opacity: disabled ? 0.5 : pressed ? 0.7 : 1 })}>
    <View style={[ui.center, big ? { width: 84, height: 84, borderRadius: 42, backgroundColor: gold } : { width: 60, height: 60, borderRadius: 30, backgroundColor: knob }]}>{children}</View>
    <Text style={[ui.section, { color: paper, textAlign: "center" }]}>{label}</Text>
  </Pressable>;
}

/** How bright the pendant's light is. It is only told once the finger lifts. */
function LightSlider({ value, change }: { value: number | null; change(percent: number): Promise<void> }) {
  const [held, setHeld] = useState<number | null>(null);
  const [problem, setProblem] = useState("");
  const width = useRef(1), left = useRef(0), now = useRef(value ?? 50), track = useRef<ComponentRef<typeof View>>(null);
  const shown = held ?? value ?? 50;
  const give = async (percent: number) => {
    setHeld(percent);
    setProblem("");
    try { await change(percent); } catch (error) { setProblem(error instanceof Error ? error.message : String(error)); } finally { setHeld(null); }
  };
  const latest = useRef(give);
  latest.current = give;
  const [pan] = useState(() => {
    const at = (pageX: number) => { now.current = Math.round(Math.max(0, Math.min(1, (pageX - left.current) / width.current)) * 20) * 5; setHeld(now.current); };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true, onMoveShouldSetPanResponder: () => true, onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => at(event.nativeEvent.pageX),
      onPanResponderMove: (event) => at(event.nativeEvent.pageX),
      onPanResponderRelease: () => { latest.current(now.current); },
      onPanResponderTerminate: () => setHeld(null),
    });
  });
  return <View style={{ borderRadius: 22, backgroundColor: raised, paddingHorizontal: 16, paddingVertical: 8, gap: 2 }}>
    <View style={[ui.row, { gap: 12 }]}>
      <Feather name="sun" size={20} color={pale} />
      <Text style={{ fontFamily: "Medium", fontSize: 16, lineHeight: 20, color: paper }}>Light</Text>
      <View ref={track} {...pan.panHandlers} accessible accessibilityRole="adjustable" accessibilityLabel="Brightness of the pendant's light"
        accessibilityValue={{ min: 0, max: 100, now: shown, text: `${shown}%` }} accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) => { give(Math.max(0, Math.min(100, shown + (event.nativeEvent.actionName === "increment" ? 20 : -20)))); }}
        onLayout={() => track.current?.measureInWindow((x, _y, w) => { left.current = x + 12; width.current = Math.max(1, w - 24); })}
        style={{ flex: 1, height: 40, flexDirection: "row", alignItems: "center" }}>
        <View pointerEvents="none" style={{ flexGrow: shown, height: 6, borderRadius: 3, backgroundColor: value === null && held === null ? seam : gold }} />
        <View pointerEvents="none" style={{ width: 24, height: 24, borderRadius: 12, marginHorizontal: -2, backgroundColor: paper }} />
        <View pointerEvents="none" style={{ flexGrow: 100 - shown, height: 6, borderRadius: 3, backgroundColor: seam }} />
      </View>
      <Text style={[ui.small, { color: pale, width: 44, textAlign: "right" }]}>{value === null && held === null ? "" : `${shown}%`}</Text>
    </View>
    {!!problem && <Text accessibilityRole="alert" style={[ui.tiny, { color: gold, paddingBottom: 6 }]}>{problem}</Text>}
  </View>;
}

/** Which of the times was tapped, as "1 hour" cannot be told from the time it came to. */
let picked: { name: string; ms: number | null } = { name: "", ms: null };

export function Pendant({ state, status, now, saved, change, colours, kept, connecting, act, mark, close, settings, web }: {
  state: Dock; status: Status | null; now: number; saved: Saved; colours: Colours; connecting: boolean;
  /** How much audio from today is on this phone, in ms. */
  kept: number;
  change(next: Saved): void; act(action: NonNullable<Dock["action"]>): void; mark(): void; close(): void; settings(): void; web(): void;
}) {
  const insets = useSafeAreaInsets();
  const [marked, setMarked] = useState(false);
  const { tone } = state;
  const off = tone === "off", paused = state.action === "resume", pausing = state.action === "cancel";
  const battery = status?.battery ?? null, room = status?.hoursFree ?? null;
  const waiting = off && status?.wish;
  const stopped = off && !waiting && status?.pausedMs != null; // it was paused when it was last here
  const evening = thisEvening(now);
  const resumeAt = status?.resumeAtMs ?? null;
  const choices: [string, number | null][] = [["30 min", now + 30 * 60_000], ["1 hour", now + 60 * 60_000], [evening.name, evening.ms], ["Never", null]];
  const chosen = resumeAt === null ? "Never" : resumeAt === evening.ms ? evening.name : picked.ms === resumeAt ? picked.name : null;

  const title = off ? "Not connected" : tone === "looking" ? "Looking for it" : paused ? "Paused" : pausing ? "Pausing" : status?.changing ? "Starting again" : "Connected";
  const about = waiting ? status.wish === "pause" ? "It will pause when it’s back." : "It will record when it’s back."
    : off ? status?.lastSyncMs ? `Last copied ${ago(status.lastSyncMs, now)}${battery === null ? "" : `, at ${battery}% battery`}.` : "Nothing copied from it yet."
    : tone === "looking" ? "Keep your pendant close to this phone."
    : paused ? resumeAt !== null && resumeAt > now ? `Connected. Not recording until ${clock(resumeAt)}.` : "Connected. The pendant has stopped recording." : pausing ? "Connected. Still recording until the pendant confirms."
    : [battery === null ? "" : `${battery}% battery.`, room === null ? "" : room < 1 ? "Almost no room left." : `Room for ${Math.floor(room)} more hour${Math.floor(room) === 1 ? "" : "s"}.`].filter(Boolean).join(" ");
  const onPendant = off ? "Out of reach" : tone === "looking" ? "Looking" : status?.pendant === "syncing" && status.total ? `${audioLength(status.total - status.received)} to copy`
    : status?.left ? `${audioLength(status.left)} to copy` : "All copied";
  const problem = status?.pauseProblem ?? (off && status?.pendant === "error" ? status.problem : null);
  const button = (label: string, icon: IconName, onPress: () => void, disabled?: boolean) =>
    <Control label={label} onPress={onPress} disabled={disabled}><Feather name={icon} size={22} color={paper} /></Control>;
  const share = battery === null ? 0 : battery / 100;

  return <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: forest }}>
    <Top onForest colours={colours} icon="chevron-down" label="Close" back={close} title="Pendant"
      right={<IconButton icon="settings" label="Settings" color={paper} fill={knob} onPress={settings} />} />
    <ScrollView contentContainerStyle={[ui.page, { flexGrow: 1, paddingBottom: 22 }]}>
      <View style={[ui.center, { flex: 1, gap: off ? 14 : 22, paddingHorizontal: 28, paddingVertical: off ? 10 : 24 }]}>
        <Ring size={off ? 150 : 172} thick={6} share={off || tone === "looking" ? 0 : state.ring.colour === "none" || state.ring.colour === "red" && share > 0.1 ? share : state.ring.share}
          colour={off || tone === "looking" ? undefined : state.ring.colour === "none" ? alive : ringColour[state.ring.colour]} star={off || paused || pausing || tone === "looking" ? ash : gold} />
        <View accessible accessibilityLiveRegion="polite" style={{ alignItems: "center", gap: 6 }}>
          <Text accessibilityRole="header" style={[ui.title, { color: paper, textAlign: "center" }]}>{title}</Text>
          {!!about && <Text style={[ui.copy, { fontSize: 16, lineHeight: 22, color: pale, textAlign: "center" }]}>{about}</Text>}
        </View>
      </View>
      <View style={{ gap: 12, paddingHorizontal: 20 }}>
        {!!problem && <Note><Text accessibilityRole="alert" style={[ui.small, { color: paper }]}>{problem}</Text></Note>}
        {paused || pausing || waiting && status.wish === "pause" ? <>
          <View style={{ gap: 10 }}>
            <Text style={[ui.section, { color: pale }]}>Resume by itself</Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              {choices.map(([name, ms]) => {
                const on = chosen === name;
                return <Pressable key={name} accessibilityRole="radio" accessibilityLabel={name} accessibilityState={{ checked: on }} onPress={() => { picked = { name, ms }; setResumeAt(ms).catch(() => {}); }}
                  style={[ui.center, { flex: 1, minHeight: 46, borderRadius: 23, backgroundColor: on ? gold : knob }]}>
                  <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontFamily: "Medium", fontSize: 16, color: on ? forest : paper }}>{name}</Text>
                </Pressable>;
              })}
            </View>
          </View>
          {waiting ? <Note>
            <Said>It is recording until then. When it reconnects, Limitful pauses it and deletes what it recorded in between.</Said>
            <Link label="Don’t pause it" onPress={() => { cancelPause().catch(() => {}); }} />
          </Note> : <Note><Said>{resumeAt === null ? "It stays off until you resume it here or hold its button for two seconds."
            : "Keep your phone nearby so it can start the pendant again. If the app is asleep by then, a notification asks you to open it."}</Said></Note>}
        </> : <>
          <View style={{ flexDirection: "row", paddingHorizontal: 6, paddingVertical: 16, borderRadius: 22, backgroundColor: raised }}>
            <Station name="Pendant" detail={onPendant}><Star size={24} colour={off ? ash : gold} /></Station>
            <Way open={tone === "on"} />
            <Station name="Phone" detail={kept ? `${span(kept)} today` : "None today"}><Feather name="smartphone" size={20} color={paper} /></Station>
            <Way open={!!saved.token && status?.computer !== "unreachable" && status?.computer !== "signed_out"} />
            <Pressable accessibilityRole="button" onPress={web}><Station name="Web app" detail={computerWords(status, !!saved.token)}><Feather name="monitor" size={20} color={paper} /></Station></Pressable>
          </View>
          {off ? <Note>
            <Said>{waiting ? "It starts recording as soon as it reconnects."
              : stopped ? "It was paused when it was last connected, so it isn’t recording. Bring it close to this phone to start it again."
              : "Bring the pendant close to this phone and check it has charge. If it’s switched on, it is still recording, and the audio will copy when it reconnects."}</Said>
            {!waiting && <Link label={stopped ? "Resume it when it’s back" : "Pause it when it’s back"} onPress={() => act(stopped ? "resume" : "pause")} />}
          </Note> : tone === "on" && <LightSlider value={saved.light} change={async (percent) => { await setLight(percent); change({ ...saved, light: percent }); }} />}
        </>}
      </View>
    </ScrollView>
    <View style={[ui.page, { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", maxWidth: 460, paddingHorizontal: 24, paddingTop: 10, paddingBottom: Math.max(18, insets.bottom + 10) }]}>
      {button(marked ? "Marked" : "Mark this", marked ? "check" : "bookmark", () => { mark(); setMarked(true); setTimeout(() => setMarked(false), 2500); }, marked || paused || stopped)}
      {off ? <Control big label={connecting ? "Connecting" : "Connect"} disabled={connecting} onPress={() => act("connect")}>
        {connecting ? <ActivityIndicator color={forest} /> : <Feather name="bluetooth" size={32} color={forest} />}
      </Control> : pausing ? <Control big label="Keep recording" onPress={() => act("cancel")}><Feather name="x" size={32} color={forest} /></Control>
        : <Control big label={paused ? "Resume" : "Pause"} disabled={tone === "looking" || !!status?.changing} onPress={() => act(paused ? "resume" : "pause")}>
          <Solid name={paused ? "play" : "pause"} size={34} colour={forest} />
        </Control>}
      {off ? button("Get help", "help-circle", () => { Linking.openURL(HELP).catch(() => {}); })
        : button(status?.pendant === "syncing" ? "Syncing" : "Sync now", "refresh-cw", () => act("sync"), tone !== "on" || status?.pendant !== "idle")}
    </View>
  </View>;
}
