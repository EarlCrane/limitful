/** One conversation: what it was about, what was said, and the sound of it. */

import Feather from "@expo/vector-icons/Feather";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Path } from "react-native-svg";
import { Button, type Colours, forest, gold, green, IconButton, knob, pale, paper, Solid, Top, ui } from "./brand";
import { clock, dayKey, dayName, elapsed, midnight, span } from "./dates";
import { measure } from "./media";
import type { Playback } from "./playback";
import { shareAudio, shareText } from "./share";
import { type Line, shape, type Talk, talkAt, toAudio, toMoment } from "./talks";
import { failed, type Library } from "./useLibrary";

function Player({ talk, playback, marked, mark }: { talk: Talk; playback: Playback; marked: boolean; mark(ms: number): void }) {
  const insets = useSafeAreaInsets();
  const [peaks, setPeaks] = useState(() => new Map<number, number[]>());
  const [width, setWidth] = useState(1);
  const ids = talk.clips.map((clip) => clip.id).join();
  useEffect(() => {
    let active = true;
    (async () => {
      for (const clip of talk.clips) {
        if (!active) return;
        // The newest recording can still be added to for a few minutes.
        const values = await measure(clip.id, clip.transcript !== null || clip.start + clip.duration < Date.now() - 600_000).catch(() => []);
        if (active) setPeaks((was) => new Map(was).set(clip.id, values));
        await new Promise((done) => setTimeout(done, 30)); // decoding holds everything else up
      }
    })();
    return () => { active = false; };
  }, [ids]);
  const mine = playback.talk?.clips.some((clip) => talk.clips.some((each) => each.id === clip.id));
  const duration = talk.audio / 1000, at = mine ? playback.at : 0, playing = mine && playback.playing;
  const seek = (seconds: number) => mine ? playback.seek(seconds) : playback.start(talk, seconds);
  const bars = shape(talk.clips, peaks);

  return <View style={{ backgroundColor: forest, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingTop: 12, paddingBottom: Math.max(12, insets.bottom) }}>
    <View style={[ui.page, { paddingHorizontal: 30, gap: 10 }]}>
      {mine && playback.error ? <Text accessibilityRole="alert" style={[ui.small, { color: paper }]}>{playback.error}</Text> : null}
      <View>
        <Pressable accessibilityRole="adjustable" accessibilityLabel="Playback position"
          accessibilityValue={{ min: 0, max: Math.ceil(duration), now: Math.round(at), text: elapsed(at) }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(event) => seek(at + (event.nativeEvent.actionName === "increment" ? 10 : -10))}
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)} onPress={(event) => seek(duration * event.nativeEvent.locationX / width)}
          style={{ height: 48, justifyContent: "center" }}>
          <View pointerEvents="none" style={[ui.between, { gap: 0 }]}>
            {bars.map((level, i) => <View key={i} style={{ width: 3, borderRadius: 1.5, height: 4 + 30 * level, backgroundColor: mine && i / bars.length <= at / duration ? gold : "#75ac97" }} />)}
          </View>
        </Pressable>
        <View style={ui.between}>
          <Text style={[ui.tiny, { fontFamily: "Medium", color: gold }]}>{elapsed(at)}</Text>
          <Text style={[ui.tiny, { color: pale }]}>{elapsed(duration)}</Text>
        </View>
      </View>
      <View style={ui.between}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Speed, ${playback.rate} times`} onPress={playback.faster}
          style={({ pressed }) => [ui.center, { width: 44, height: 44, borderRadius: 22, backgroundColor: knob, opacity: pressed ? 0.6 : 1 }]}>
          <Text maxFontSizeMultiplier={1} style={{ fontFamily: "Medium", fontSize: playback.rate === 0.75 ? 14 : 16, color: paper }}>{playback.rate}×</Text>
        </Pressable>
        <IconButton label="Back 10 seconds" icon="rotate-ccw" size={22} color={paper} onPress={() => seek(at - 10)} />
        <Pressable accessibilityRole="button" accessibilityLabel={playing ? "Pause" : "Play"} onPress={() => mine ? playback.toggle() : playback.start(talk, 0)}
          style={({ pressed }) => [ui.center, { width: 60, height: 60, borderRadius: 30, backgroundColor: gold, opacity: pressed ? 0.7 : 1 }]}>
          {mine && playback.loading ? <ActivityIndicator color={forest} /> : <Solid name={playing ? "pause" : "play"} size={26} colour={forest} />}
        </Pressable>
        <IconButton label="Forward 10 seconds" icon="rotate-cw" size={22} color={paper} onPress={() => seek(at + 10)} />
        <IconButton label={marked ? "Remove the mark here" : "Mark this moment"} icon="bookmark" color={marked ? forest : paper} fill={marked ? gold : knob}
          onPress={() => mark(toMoment(talk.clips, at).ms)} />
      </View>
    </View>
  </View>;
}

export function Conversation({ at, library, playback, colours: c, now, close }: {
  /** Any moment inside it. */
  at: number; library: Library; playback: Playback; colours: Colours; now: number; close(): void;
}) {
  const insets = useSafeAreaInsets();
  const [talk, setTalk] = useState<Talk | null | undefined>(undefined);
  const [name, setName] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const day = midnight(at);
  const list = useRef<FlatList<Line>>(null);
  useEffect(() => {
    let active = true;
    async function load() {
      const cached = talkAt(await library.talksOn(day), at);
      if (!active) return;
      if (cached) { setTalk(cached); return; }
      await library.linkedDay(day);
      const fresh = talkAt(await library.talksOn(day), at);
      if (active) setTalk(fresh ?? null);
    }
    load().catch(failed);
    return () => { active = false; };
  }, [at, day, library.local, library.version]);
  const mine = !!talk && !!playback.talk?.clips.some((clip) => talk.clips.some((each) => each.id === clip.id));
  // The line being heard: the last to have begun.
  const current = talk && mine ? talk.lines.reduce((best, line, i) => line.start <= playback.moment + 500 ? i : best, -1) : -1;
  useEffect(() => {
    if (current > 0 && playback.playing) list.current?.scrollToIndex({ index: current, viewPosition: 0.35, animated: true });
  }, [current]);
  // Opened at a moment in the middle, as from a search: begin there.
  const aimed = useRef(false);
  useEffect(() => {
    if (!talk || aimed.current) return;
    aimed.current = true;
    const line = talk.lines.findIndex((each) => each.end > at);
    if (line > 0 && at > talk.start + 1000) setTimeout(() => list.current?.scrollToIndex({ index: line, viewPosition: 0.3, animated: true }), 300);
  }, [talk]);

  if (!talk) return <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: c.bg }}>
    <Top back={close} colours={c} />
    {talk === null && <Text style={[ui.copy, { color: c.muted, textAlign: "center", padding: 34 }]}>This conversation is no longer on this phone.</Text>}
  </View>;

  const { local, linked, speech } = library;
  const status = new Map(library.reminders.map((item) => [item.id, item]));
  const spot = toMoment(talk.clips, mine ? playback.at : 0).ms;
  const near = talk.marks.find((mark) => Math.abs(mark.at - spot) < 5000);
  const save = async () => {
    const title = name?.trim();
    setName(null);
    if (!title || title === talk.title) return;
    if (talk.id !== null && linked) { await linked.rename(dayKey(day), talk.id, title); library.again(); }
    if (talk.clips.length) await local!.library.rename(talk.clips[0].id, title);
    library.redraw();
  };
  const erase = () => Alert.alert("Delete this audio?",
    "The audio, this phone’s own transcript, and the summary, reminders and Ask answers made from it are removed and not downloaded again, and the pendant may clear its copy. This may be your only copy. What the web app has stays there.", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => {
        if (mine) playback.close();
        (async () => { for (const clip of talk.clips) await local!.library.erase(clip.id); })().then(() => { library.redraw(); close(); }).catch(failed);
      } },
    ]);
  const share = () => Alert.alert("Share this conversation", undefined, [
    ...(talk.clips.length ? [{ text: "Audio", onPress: () => { shareAudio(talk).catch(failed); } }] : []),
    ...(talk.lines.length ? [{ text: "Transcript", onPress: () => { shareText(talk).catch(failed); } }] : []),
    { text: "Cancel", style: "cancel" as const },
  ]);
  const more = () => Alert.alert(talk.title, undefined, [
    { text: "Rename", onPress: () => setName(talk.title) },
    ...(talk.clips.length ? [{ text: "Delete the audio", style: "destructive" as const, onPress: erase }] : []),
    { text: "Cancel", style: "cancel" as const },
  ]);

  return <KeyboardAvoidingView behavior="padding" style={{ flex: 1, paddingTop: insets.top, backgroundColor: c.bg }}>
    <Top back={close} colours={c} right={<View style={[ui.row, { gap: 8 }]}>
      <IconButton icon="share" label="Share conversation" color={c.ink} fill={c.wash} onPress={share} />
      <IconButton icon="more-horizontal" label="More" color={c.ink} fill={c.wash} onPress={more} />
    </View>} />
    <FlatList ref={list} style={{ flex: 1 }} data={talk.lines} keyExtractor={(line, i) => `${line.start}-${i}`} contentContainerStyle={[ui.page, { paddingBottom: 28 }]}
      keyboardShouldPersistTaps="handled" onScrollToIndexFailed={({ index, averageItemLength }) => {
        list.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
        setTimeout(() => list.current?.scrollToIndex({ index, viewPosition: 0.3, animated: true }), 120);
      }}
      ListHeaderComponent={<View style={{ gap: 18, paddingBottom: 14 }}>
        <View style={{ gap: 6, paddingHorizontal: 20 }}>
          <Text style={[ui.small, { lineHeight: 20, color: c.muted }]}>{dayName(day, now)}, {clock(talk.start)}, {span(talk.audio || talk.end - talk.start)}</Text>
          {name === null ? <Text accessibilityRole="header" onLongPress={() => setName(talk.title)} style={[ui.title, { fontSize: 31, lineHeight: 38, color: c.ink }]}>{talk.title}</Text>
            : <View style={ui.row}>
              <TextInput autoFocus value={name} onChangeText={setName} maxLength={160} accessibilityLabel="Name of this conversation" returnKeyType="done"
                onSubmitEditing={() => { save().catch(failed); }} style={[ui.input, { flex: 1, color: c.ink, backgroundColor: c.panel, borderColor: c.accent }]} />
              <IconButton icon="check" label="Save name" color={paper} fill={green} onPress={() => { save().catch(failed); }} />
            </View>}
        </View>
        {(talk.id !== null || talk.told || !talk.lines.length || library.claude) && <View style={{ marginHorizontal: 12, padding: 16, gap: 12, borderRadius: 20, backgroundColor: c.wash }}>
          {(talk.id !== null || talk.told || !talk.untold && !talk.lines.length) && <Text selectable style={[ui.copy, { fontSize: 16, lineHeight: 24, color: c.ink }]}>{talk.summary}</Text>}
          {talk.untold > 0 && !talk.lines.length && <Text style={[ui.copy, { fontSize: 16, lineHeight: 24, color: c.ink }]}>
            {speech.problem ?? (speech.on ? "It is being turned into text, and shows up here when it’s done." : linked ? "Your computer turns it into text once it has the audio. This phone can do it too, without a connection."
              : "This phone can turn it into text, without a connection.")}
          </Text>}
          {talk.untold > 0 && !talk.lines.length && (!speech.on || !!speech.problem) && <Button colours={c} icon="type" busy={speech.state === "downloading"} label={speech.state === "downloading" ? `Downloading, ${speech.size}` : speech.problem ? "Try again" : speech.offer}
            onPress={library.startSpeech} />}
          {library.claude && !talk.told && talk.lines.length > 0 && <Button colours={c} look="quiet" icon="align-left" busy={writing} label={writing ? "Claude is reading it" : "Summarise"}
            onPress={() => { setWriting(true); library.write(talk).catch(failed).finally(() => setWriting(false)); }} />}
          {talk.reminders.length > 0 && <View style={{ gap: 4, borderTopWidth: 1, borderTopColor: c.washLine, paddingTop: 8 }}>
            {talk.reminders.map((each) => {
              const item = status.get(each.id) ?? { ...each, from: talk.title };
              const done = item.status === "done";
              return <Pressable key={each.id} accessibilityRole="checkbox" accessibilityLabel={each.text} accessibilityState={{ checked: done }} style={[ui.row, { minHeight: 32, paddingVertical: 4 }]}
                onPress={() => { library.tick(item).then(() => { library.redraw(); library.again(); }).catch(failed); }}>
                <Tick at={done ? 1 : 0} size={20} edge={c.accent} />
                <Text style={[ui.label, { flex: 1, fontSize: 16, color: done ? c.muted : c.ink, textDecorationLine: done ? "line-through" : "none" }]}>{each.text}</Text>
              </Pressable>;
            })}
          </View>}
        </View>}
      </View>}
      renderItem={({ item, index }) => {
        const flagged = talk.marks.some((mark) => mark.at >= item.start && mark.at < (talk.lines[index + 1]?.start ?? Infinity));
        return <Pressable accessibilityRole="button" accessibilityHint={talk.clips.length ? "Plays from here" : undefined} disabled={!talk.clips.length}
          onPress={() => playback.start(talk, toAudio(talk.clips, item.start))}
          style={({ pressed }) => ({ marginHorizontal: 8, paddingHorizontal: 12, paddingVertical: 10, gap: 3, borderRadius: 14, opacity: pressed ? 0.7 : 1, backgroundColor: index === current ? c.mark : "transparent" })}>
          <View style={[ui.row, { gap: 8 }]}>
            {!!item.who && <Text style={{ fontFamily: "Semi", fontSize: 15, lineHeight: 20, color: c.accent }}>{item.who}</Text>}
            <Text style={[ui.tiny, { color: c.muted }]}>{clock(item.start).replace(/\s?[AP]M$/i, "")}</Text>
            {flagged && <View accessible accessibilityLabel="Marked"><Feather name="bookmark" size={14} color={c.accent} /></View>}
          </View>
          <Text style={[ui.said, { color: c.ink }]}>{item.text}</Text>
        </Pressable>;
      }} />
    {talk.clips.length ? <Player talk={talk} playback={playback} marked={!!near}
      mark={(ms) => { (near ? local!.library.unmark(near.id).then(library.redraw) : library.mark(ms)).catch(failed); }} />
      : <Text style={[ui.small, { color: c.muted, textAlign: "center", paddingHorizontal: 30, paddingTop: 10, paddingBottom: insets.bottom + 14 }]}>The audio is on your computer, not on this phone.</Text>}
  </KeyboardAvoidingView>;
}

/** `at` is how far it is ticked, 0 to 1: the circle fills, then the tick is drawn. */
export function Tick({ at, size, edge }: { at: number; size: number; edge: string }) {
  const fill = Math.min(1, at / 0.5), drawn = Math.max(0, (at - 0.3) / 0.7);
  return <View style={{ width: size, height: size }}>
    {at < 1 && <View style={[StyleSheet.absoluteFill, { borderRadius: size / 2, borderWidth: 2, borderColor: edge }]} />}
    {at > 0 && <Svg width={size} height={size} viewBox="0 0 24 24" style={StyleSheet.absoluteFill}>
      <Circle cx={12} cy={12} r={12 * fill} fill={green} />
      {drawn > 0 && <Path d="M 7.04 12 L 10.14 15.1 L 16.96 8.28" fill="none" stroke={paper} strokeWidth={1.24} strokeLinecap="round" strokeLinejoin="round"
        strokeDasharray={[TICK, TICK]} strokeDashoffset={TICK * (1 - drawn)} />}
    </Svg>}
  </View>;
}
const TICK = 14.1; // the length of the path above
