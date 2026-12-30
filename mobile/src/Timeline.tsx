import Feather from "@expo/vector-icons/Feather";
import { type ReactElement, useState } from "react";
import { FlatList, Modal, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { type Colours, forest, gold, green, IconButton, pale, paper, Signal, ui } from "./brand";
import { clock, displayDay, elapsed, midnight, week } from "./dates";
import type { Calendar as Day } from "./day";
import type { Clip } from "./library";

const count = (n: number) => n + (n === 1 ? " recording" : " recordings");
const dayLabel = (ms: number) => new Date(ms).toLocaleDateString([], {
  day: "numeric", month: "long", year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : "numeric",
});

export function Calendar({ c, current, dates, choose, search, starred }: {
  c: Colours; current: number; dates: Day[]; choose(ms: number): void; search(): void; starred?(): void;
}) {
  const [open, setOpen] = useState(false);
  const available = new Set(dates.map(d => midnight(d.start)));
  const today = midnight(Date.now());
  return <>
    <View style={[ui.between, { marginTop: 16 }]}>
      <Pressable onPress={() => setOpen(true)} accessibilityLabel="Browse recording dates" accessibilityRole="button"
        style={[ui.row, { minHeight: 48, flexShrink: 1 }]}>
        <Text numberOfLines={1} adjustsFontSizeToFit style={[ui.title, { color: paper, flexShrink: 1 }]}>{dayLabel(current)}</Text>
        <Feather name="chevron-down" size={20} color={gold} />
      </Pressable>
      <View style={[ui.row, { gap: 8 }]}>
        {starred && <IconButton icon="star" label="Starred moments" color={paper} fill="#253a30" onPress={starred} />}
        <IconButton icon="search" label="Search recordings" color={paper} fill="#253a30" onPress={search} />
      </View>
    </View>
    <View style={[ui.between, { gap: 4, marginTop: 14 }]}>
      {week(current, today).map(ms => {
        const selected = ms === current;
        const disabled = ms > today && !available.has(ms);
        return <Pressable key={ms} accessibilityRole="button" accessibilityState={{selected, disabled}}
          accessibilityLabel={displayDay(ms) + (available.has(ms) ? ", has recordings" : "")}
          disabled={disabled} onPress={() => choose(ms)}
          style={[ui.center, { flex: 1, maxWidth: 54, borderRadius: 14, backgroundColor: selected ? gold : "transparent",
            opacity: disabled ? 0.5 : 1, paddingVertical: 8, gap: 4 }]}>
          <Text maxFontSizeMultiplier={1.25} style={{ color: selected ? forest : pale, fontFamily: "Medium", fontSize: 12 }}>
            {new Date(ms).toLocaleDateString([], { weekday: "short" })}
          </Text>
          <Text maxFontSizeMultiplier={1.25} style={{ color: selected ? forest : paper, fontFamily: "Semi", fontSize: 18 }}>{new Date(ms).getDate()}</Text>
          <View style={{ height: 4, width: 4, borderRadius: 2, backgroundColor: available.has(ms) ? selected ? forest : gold : "transparent" }} />
        </Pressable>;
      })}
    </View>
    <Modal visible={open} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setOpen(false)}>
      <SafeAreaView edges={["bottom"]} style={{ backgroundColor: c.bg, flex: 1, padding: 22 }}>
        <View style={ui.between}>
          <Text style={[ui.title, { color: c.ink }]}>Browse days</Text>
          <IconButton label="Close dates" icon="x" color={c.ink} fill={c.wash} onPress={() => setOpen(false)} />
        </View>
        <FlatList data={available.has(today) ? dates : [{ start: today, total: 0, duration: 0 }, ...dates]}
          keyExtractor={item => String(item.start)} renderItem={({item}) =>
            <Pressable accessibilityRole="button" onPress={() => { choose(midnight(item.start)); setOpen(false); }}
              style={[ui.between, { paddingVertical: 17, borderBottomColor: c.line, borderBottomWidth: 1 }]}>
              <View style={{ flex: 1 }}>
                <Text style={[ui.label, { color: c.ink }]}>{midnight(item.start) === today ? "Today" : displayDay(item.start)}</Text>
                <Text style={[ui.small, { color: c.muted }]}>{item.note ?? count(item.total)}</Text>
              </View>
              {midnight(item.start) === current && <Feather name="check" size={20} color={c.accent} />}
            </Pressable>} />
      </SafeAreaView>
    </Modal>
  </>;
}

export function Timeline({ c, clips, dates, current, query, open, more, ready, settings, latest, header }: {
  c: Colours; clips: Clip[]; dates: Day[]; current: number; query: string; open(clip: Clip, play: boolean): void;
  more?(): void; ready: boolean; settings(): void; latest(): void;
  /** The computer's account of the day, above what only this phone has. */
  header?: ReactElement;
}) {
  const stats = dates.find(day => midnight(day.start) === current);
  const today = midnight(Date.now()) === current;
  return <FlatList key={current} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
    data={clips} keyExtractor={item => String(item.id)} contentContainerStyle={[ui.screen, {gap: 0, paddingTop: 23}]}
    ListHeaderComponent={header ?? (stats && !query ? <View style={[ui.between, {marginBottom: 22}]}>
      <Text style={[ui.eyebrow, {color: c.muted}]}>{today ? "Today" : new Date(current).toLocaleDateString([], {weekday: "long"})}</Text>
      <Text style={[ui.small, {color: c.muted}]}>{count(stats.total)}  ·  {elapsed(stats.duration / 1000)}</Text>
    </View> : undefined)}
    ListEmptyComponent={ready && !header ? <View style={[ui.center, {paddingTop: 32, gap: 12}]}>
      <Signal compact />
      <Text style={[ui.heading, {color: c.ink, textAlign: "center"}]}>
        {query ? "No matches" : dates.length ? "No recordings this day" : "Your first recording"}
      </Text>
      <Text style={[ui.copy, {color: c.muted, maxWidth: 290, textAlign: "center"}]}>
        {query ? "Try another word or phrase." : !dates.length || today ? "Keep your pendant nearby. New recordings will appear here as they sync." : "Choose another date to browse your Lifelog."}
      </Text>
      {!query && <Pressable accessibilityRole="button" onPress={dates.length ? latest : settings}
        style={[ui.row, {paddingVertical: 12}]}>
        <Text style={[ui.label, {color: c.accent}]}>{dates.length ? "Latest recordings" : "Check pendant"}</Text>
        <Feather name="arrow-right" color={c.accent} size={17} />
      </Pressable>}
    </View> : undefined}
    ListFooterComponent={more ? <Pressable accessibilityRole="button" onPress={more} style={{padding: 14}}>
      <Text style={[ui.label, {color: c.accent}]}>Show earlier recordings</Text>
    </Pressable> : undefined}
    renderItem={({item, index}) => {
      const time = clock(item.start);
      const title = item.title || "Recording at " + time;
      const audioOnly = !item.title && item.transcript === null;
      return <View style={{flexDirection: "row", gap: 14}}>
        <View style={{width: 12, alignItems: "center"}}>
          {index < clips.length - 1 && <View style={{position: "absolute", top: 10, bottom: -10, width: 1, backgroundColor: c.line}} />}
          <View style={{width: 11, height: 11, marginTop: 5, borderRadius: 6, borderWidth: 2,
            borderColor: index ? c.accent : gold, backgroundColor: index ? c.bg : gold}} />
        </View>
        <View style={{flex: 1, paddingBottom: 26}}>
          <View style={[ui.row, {gap: 12}]}>
            <Pressable accessibilityRole="button" accessibilityLabel={[title, item.transcript?.slice(0, 120)].filter(Boolean).join(". ")} onPress={() => open(item, false)}
              style={({pressed}) => [{flex: 1, opacity: pressed ? 0.65 : 1, gap: 6}]}>
              <Text style={audioOnly ? [ui.heading, {color: c.ink}] : [ui.small, {color: c.accent, fontFamily: "Medium"}]}>
                {query ? dayLabel(item.start) + "  ·  " : ""}{time}
                {!audioOnly && <Text style={{color: c.muted, fontFamily: "Outfit"}}>   ·   {elapsed(item.duration / 1000)}</Text>}
              </Text>
              {!!item.title && <Text style={[ui.heading, {color: c.ink}]} numberOfLines={2}>{item.title}</Text>}
              {audioOnly ? <Text style={[ui.small, {color: c.muted}]}>Audio  ·  {elapsed(item.duration / 1000)}</Text> :
              <Text numberOfLines={item.title ? 2 : 3} style={[item.title ? ui.copy : ui.voice,
                {color: item.title ? c.muted : c.ink, fontSize: item.title ? 16 : 21, lineHeight: item.title ? 22 : 28}]}>
                {item.transcript === null ? "Listen offline" : item.transcript || "No speech detected"}
              </Text>}
            </Pressable>
            <IconButton icon="play" label={"Play " + title} color={index ? c.accent : paper}
              fill={index ? c.wash : green} size={18} onPress={() => open(item, true)} />
          </View>
          {index < clips.length - 1 && <View style={{height: 1, backgroundColor: c.line, marginTop: 22}} />}
        </View>
      </View>;
    }} />;
}
