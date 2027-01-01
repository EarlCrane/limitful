/** The first tab: one day, its shape, and what was said in it. */

import Feather from "@expo/vector-icons/Feather";
import { useEffect, useState } from "react";
import { FlatList, Pressable, Text, View } from "react-native";
import { Button, type Colours, IconButton, Star, ui } from "./brand";
import { clock, dayKey, dayName, displayDay, midnight, span } from "./dates";
import { Days } from "./Days";
import { starredLine, type Star as StarredMoment } from "./day";
import type { Recap } from "./library";
import { glance, type Talk } from "./talks";
import { failed, type Library } from "./useLibrary";

/** "4:12", as the column is narrow and the order says which half of the day it is. */
const short = (ms: number) => clock(ms).replace(/\s?[AP]M$/i, "");
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

function Glance({ talks, day, now, c }: { talks: Talk[]; day: number; now: number; c: Colours }) {
  const { bars, ticks } = glance(talks, day, now);
  return <View accessible accessibilityLabel={`${count(talks.length, "conversation")}, ${span(talks.reduce((sum, talk) => sum + (talk.audio || talk.end - talk.start), 0))} in all`}
    style={{ paddingHorizontal: 20, paddingBottom: 12, gap: 6 }}>
    <View style={{ height: 40, flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between" }}>
      {bars.map(({ level, newest }, i) => <View key={i} style={{ width: 3, height: 3 + 35 * level, borderRadius: 1.5,
        backgroundColor: newest ? c.ink : c.accent, opacity: newest ? 1 : 0.75 }} />)}
    </View>
    <View style={{ height: 16 }}>
      {ticks.map(({ at, name }, i) => <Text key={i} maxFontSizeMultiplier={1.1} style={{ position: "absolute", width: 70, fontFamily: "Outfit", fontSize: 13, lineHeight: 16, color: c.muted,
        ...(at === 0 ? { left: 0 } : at === 1 ? { right: 0, textAlign: "right" } : { left: `${at * 100}%`, marginLeft: -35, textAlign: "center" }) }}>{name}</Text>)}
    </View>
  </View>;
}

export function Lifelog({ library, colours: c, now, settings, pendant, open }: {
  library: Library; colours: Colours; now: number; settings(): void; pendant(): void; open(talk: Talk): void;
}) {
  const { days, linked, version } = library;
  const today = midnight(now);
  const [chosen, choose] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const [showStars, setShowStars] = useState(false);
  const [allStars, setAllStars] = useState<{ stars: StarredMoment[]; saved: boolean } | null>(null);
  const [starError, setStarError] = useState(false);
  const [shown, setShown] = useState<{ day: number; talks: Talk[]; recap: Omit<Recap, "signature"> | null; stars: StarredMoment[] } | null>(null);
  // Today, unless there is nothing on it: then the latest day there is.
  const day = chosen ?? (days?.length && !days.some((each) => each.day === today) ? days[0].day : today);
  useEffect(() => {
    if (!days) return;
    let active = true;
    async function load() {
      const [cached, headline] = await Promise.all([library.talksOn(day), library.recap(day)]);
      if (!active) return;
      const previous = await linked?.day(dayKey(day));
      if (!active) return;
      setShown({ day, talks: cached, recap: previous?.recap ?? headline, stars: previous?.stars ?? [] });
      const fresh = await library.linkedDay(day);
      if (!active || !fresh) return;
      const [talks, recap] = await Promise.all([library.talksOn(day), library.recap(day)]);
      if (active) setShown({ day, talks, recap: fresh.recap ?? recap, stars: fresh.stars ?? [] });
    }
    load().catch(failed);
    return () => { active = false; };
  }, [day, days, linked, version]);
  useEffect(() => {
    if (!showStars || !linked) return;
    let active = true;
    setAllStars(null);
    setStarError(false);
    linked.starred().then((value) => { if (active) setAllStars(value); })
      .catch(() => { if (active) setStarError(true); });
    return () => { active = false; };
  }, [showStars, linked]);
  const talks = shown?.day === day ? shown.talks : null;
  const recap = shown?.day === day ? shown.recap : null;
  const stars = shown?.day === day ? shown.stars : [];
  const { on, state, problem, size, offer } = library.speech;
  const waiting = !!talks?.some((talk) => talk.untold && !talk.lines.length);
  const name = dayName(day, now);
  const long = displayDay(day);

  if (showStars && linked) return <View style={{ flex: 1 }}>
    <View style={[ui.page, ui.between, { paddingHorizontal: 20, paddingBottom: 14 }]}>
      <Text accessibilityRole="header" style={[ui.title, { color: c.ink, flexShrink: 1 }]}>Starred moments</Text>
      <IconButton icon="x" label="Close starred moments" color={c.ink} fill={c.wash} onPress={() => setShowStars(false)} />
    </View>
    <FlatList style={{ flex: 1 }} data={allStars?.stars ?? []} keyExtractor={(item) => String(item.id)}
      contentContainerStyle={[ui.page, { paddingHorizontal: 20, paddingBottom: 16 }]}
      ListHeaderComponent={allStars?.saved ? <Text style={[ui.small, { color: c.muted }]}>Showing stars saved on this phone</Text> : undefined}
      ListEmptyComponent={<Text style={[ui.small, { color: c.muted, paddingVertical: 20 }]}>{starError
        ? "The web app couldn't show its starred moments." : !allStars ? "Loading…" : "No starred moments yet."}</Text>}
      renderItem={({ item }) => <Pressable accessibilityRole="button" onPress={() => {
        choose(midnight(item.ts)); setShowStars(false);
      }} style={{ gap: 4, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: c.line }}>
        <Text style={[ui.tiny, { color: c.muted }]}>{dayName(item.ts, now)}, {clock(item.ts)}</Text>
        <Text numberOfLines={3} style={[ui.said, { color: c.ink }]}>{starredLine(item)?.text || item.title || "No words around this star yet"}</Text>
      </Pressable>} />
  </View>;

  return <View style={{ flex: 1 }}>
    <View style={ui.page}>
      <View style={[ui.between, { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 14 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${name === long ? "" : name + ", "}${long}. Choose a day`} onPress={() => setPicking(true)}
          style={({ pressed }) => ({ flex: 1, opacity: pressed ? 0.6 : 1 })}>
          <View style={[ui.row, { gap: 8 }]}>
            <Text numberOfLines={1} adjustsFontSizeToFit style={[ui.title, { color: c.ink, flexShrink: 1 }]}>
              {name === long ? new Date(day).toLocaleDateString([], { month: "long", day: "numeric" }) : name}
            </Text>
            <Feather name="chevron-down" size={22} color={c.accent} />
          </View>
          <Text style={[ui.small, { lineHeight: 20, color: c.muted }]}>
            {name === long ? new Date(day).toLocaleDateString([], { weekday: "long", year: day < new Date(today).setMonth(0, 1) ? "numeric" : undefined }) : long}
          </Text>
        </Pressable>
        {!!linked && <IconButton icon="star" label="Starred moments" color={c.ink} fill={c.wash} onPress={() => setShowStars(true)} />}
        <IconButton icon="settings" label="Settings" color={c.ink} fill={c.wash} onPress={settings} />
      </View>
    </View>
    <FlatList style={{ flex: 1 }} data={talks ?? []} keyExtractor={(talk) => `${talk.id ?? "p"}-${talk.start}`} contentContainerStyle={[ui.page, { flexGrow: 1, paddingBottom: 16 }]}
      ListHeaderComponent={talks?.length || stars.length || recap?.headline ? <View style={{ borderBottomWidth: 1, borderBottomColor: c.line }}>
        {!!talks?.length && <Glance talks={talks} day={day} now={now} c={c} />}
        {!!recap?.headline && <Told key={day} recap={recap} c={c} />}
        {!!stars.length && <View style={{ gap: 8, paddingHorizontal: 20, paddingBottom: 14 }}>
          <Text style={[ui.heading, { color: c.ink }]}>Starred moments</Text>
          {stars.map((star) => <Text key={star.id} style={[ui.small, { color: c.muted }]}>
            {clock(star.ts)} · {starredLine(star)?.text || star.title || "No words around this star yet"}
          </Text>)}
        </View>}
      </View> : undefined}
      ListEmptyComponent={talks && !stars.length ? <View style={[ui.center, { flex: 1, gap: 14, padding: 34 }]}>
        <Star size={56} />
        <Text style={[ui.heading, { fontSize: 24, lineHeight: 30, color: c.ink, textAlign: "center" }]}>{days?.length ? day === today ? "Nothing yet today" : "Nothing on this day" : "Your first conversation will show up here"}</Text>
        <Text style={[ui.small, { color: c.muted, textAlign: "center", maxWidth: 290 }]}>
          {days?.length && day !== today ? "Choose another day from the calendar." : "Wear the pendant and keep your phone nearby. What it hears arrives by itself."}
        </Text>
        {days?.length ? <Button look="quiet" label="Choose a day" colours={c} onPress={() => setPicking(true)} /> : <Button look="quiet" label="Check the pendant" colours={c} onPress={pendant} />}
      </View> : undefined}
      renderItem={({ item, index }) => <Pressable accessibilityRole="button" accessibilityLabel={`${item.title}. ${clock(item.start)}. ${item.summary.slice(0, 160)}`} onPress={() => open(item)}
        style={({ pressed }) => ({ flexDirection: "row", gap: 12, marginHorizontal: 20, paddingVertical: 15, borderBottomColor: c.line,
          borderBottomWidth: index < talks!.length - 1 ? 1 : 0, opacity: pressed ? 0.6 : 1 })}>
        <View style={{ width: 58, paddingTop: 3, gap: 1 }}>
          <Text maxFontSizeMultiplier={1.3} style={{ fontFamily: "Medium", fontSize: 15, lineHeight: 20, color: c.ink }}>{short(item.start)}</Text>
          <Text maxFontSizeMultiplier={1.3} style={[ui.tiny, { color: c.muted }]}>{span(item.audio || item.end - item.start)}</Text>
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <Text numberOfLines={2} style={[ui.heading, { color: c.ink }]}>{item.title}</Text>
          <Text numberOfLines={3} style={[ui.small, { color: c.muted }]}>{item.summary}</Text>
          {(item.reminders.length > 0 || item.marks.length > 0) && <View style={[ui.row, { gap: 14, paddingTop: 4 }]}>
            {item.reminders.length > 0 && <Tag icon="check-circle" label={count(item.reminders.length, "reminder")} c={c} />}
            {item.marks.length > 0 && <Tag icon="bookmark" label={count(item.marks.length, "mark")} c={c} />}
          </View>}
        </View>
      </Pressable>}
      ListFooterComponent={talks?.length && (waiting && (!on || state || problem) || library.claudeProblem) ? <View style={{ gap: 14, paddingHorizontal: 20, paddingTop: 14 }}>
        {[waiting ? problem : null, library.claudeProblem].map((each, i) => each && <Text key={i} accessibilityRole="alert" style={[ui.small, { color: c.bad, textAlign: "center" }]}>{each}</Text>)}
        {state === "hearing" ? waiting && <Text style={[ui.small, { color: c.muted, textAlign: "center" }]}>Turning speech into text.</Text>
          : waiting && <Button look="quiet" icon="type" colours={c} busy={state === "downloading"} onPress={library.startSpeech}
            label={state === "downloading" ? `Downloading, ${size}` : problem ? "Try again" : offer} />}
      </View> : undefined} />
    <Days visible={picking} colours={c} days={days ?? []} current={day} today={today} close={() => setPicking(false)}
      choose={(ms) => { choose(ms === today ? null : ms); setPicking(false); }} />
  </View>;
}

/** The day in a sentence, and in a few points once tapped. */
function Told({ recap: { headline, points }, c }: { recap: Omit<Recap, "signature">; c: Colours }) {
  const [open, setOpen] = useState(false);
  return <Pressable accessibilityRole={points.length ? "button" : "text"} accessibilityState={points.length ? { expanded: open } : undefined} disabled={!points.length} onPress={() => setOpen(!open)}
    style={({ pressed }) => ({ marginHorizontal: 20, marginBottom: 16, padding: 16, gap: 10, borderRadius: 20, backgroundColor: c.wash, opacity: pressed ? 0.7 : 1 })}>
    <View style={{ flexDirection: "row", gap: 10 }}>
      <Text style={[ui.copy, { flex: 1, color: c.ink }]}>{headline}</Text>
      {points.length > 0 && <Feather name={open ? "chevron-up" : "chevron-down"} size={20} color={c.accent} style={{ paddingTop: 3 }} />}
    </View>
    {open && points.map((point, i) => <Text key={i} style={[ui.small, { color: c.muted }]}>• {point}</Text>)}
  </Pressable>;
}

function Tag({ icon, label, c }: { icon: "check-circle" | "bookmark"; label: string; c: Colours }) {
  return <View style={[ui.row, { gap: 6 }]}>
    <Feather name={icon} size={15} color={c.accent} />
    <Text style={[ui.tiny, { fontFamily: "Medium", color: c.accent }]}>{label}</Text>
  </View>;
}
