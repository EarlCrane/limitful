/** The second tab: find what was said. A question typed here is handed to the Ask tab. */

import Feather from "@expo/vector-icons/Feather";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { Hit as DesktopHit } from "./archive";
import { type Colours, IconButton, Star, ui } from "./brand";
import { clock, dayName, midnight } from "./dates";
import type { Hit } from "./talks";
import { failed, type Library } from "./useLibrary";

export function Search({ library, colours: c, now, open, ask }: { library: Library; colours: Colours; now: number; open(at: number): void; ask(question: string): void }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ query: string; hits: Hit[] } | null>(null);
  const [desktop, setDesktop] = useState<{ query: string; hits: DesktopHit[]; saved: boolean } | null>(null);
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const { linked, version } = library;
  const typed = query.trim();

  useEffect(() => {
    if (!typed) { setHits(null); setDesktop(null); return; }
    let active = true;
    setDesktop(null);
    const timer = setTimeout(() => {
      library.search(typed).then((found) => { if (active) setHits({ query: typed, hits: found }); }).catch(failed);
      linked?.search(typed).then((found) => { if (active) setDesktop({ query: typed, ...found }); })
        .catch((error) => { if (active) failed(error); });
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [typed, linked, version]);

  return <View style={[ui.page, { flex: 1 }]}>
    <View style={{ gap: 12, paddingHorizontal: 20, paddingTop: 4, paddingBottom: 16 }}>
      <Text accessibilityRole="header" style={[ui.title, { color: c.ink }]}>Search</Text>
      <View style={[ui.row, { minHeight: 52, paddingLeft: 16, paddingRight: 4, borderWidth: 1.5, borderRadius: 18, borderColor: typed ? c.accent : c.line, backgroundColor: c.panel }]}>
        <Feather name="search" size={20} color={c.muted} />
        <TextInput ref={field} value={query} onChangeText={setQuery} placeholder="Find what was said" placeholderTextColor={c.muted}
          accessibilityLabel="Search your Lifelog" returnKeyType="search" autoCorrect={false}
          style={{ flex: 1, minHeight: 48, fontFamily: "Outfit", fontSize: 17, color: c.ink }} />
        {!!query && <IconButton icon="x" label="Clear search" color={c.muted} onPress={() => { setQuery(""); field.current?.focus(); }} />}
      </View>
    </View>
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ gap: 18, paddingHorizontal: 20, paddingBottom: 20 }}>
      {!typed && <View style={[ui.center, { gap: 12, paddingTop: 48, paddingHorizontal: 20 }]}>
        <Star size={48} />
        <Text style={[ui.small, { color: c.muted, textAlign: "center" }]}>{linked
          ? "Search this phone and your linked web app. Saved transcripts are available offline."
          : "Type a name or a word. This searches transcripts on this phone without a connection."}</Text>
      </View>}
      {!!typed && <Pressable accessibilityRole="button" accessibilityLabel={`Ask: ${typed}`} onPress={() => { Keyboard.dismiss(); ask(typed); }} style={({ pressed }) => [ui.row, { minHeight: 48, paddingHorizontal: 16, borderRadius: 18, backgroundColor: c.wash, opacity: pressed ? 0.7 : 1 }]}>
        <Feather name="message-circle" size={18} color={c.accent} /><Text numberOfLines={1} style={[ui.section, { flex: 1, color: c.accent }]}>Ask “{typed}”</Text><Feather name="arrow-right" size={18} color={c.accent} />
      </Pressable>}
      {!!typed && hits?.query === typed && <View>
        <Text style={[ui.section, { color: c.muted, paddingBottom: 2 }]}>{hits.hits.length ? "On this phone" : "Nothing found on this phone"}</Text>
        {hits.hits.map((hit, i) => <Pressable key={`${hit.talk.start}-${hit.talk.id}`} accessibilityRole="button" onPress={() => { Keyboard.dismiss(); open(hit.at); }}
          accessibilityLabel={`${hit.talk.title}. ${dayName(hit.talk.start, now)}. ${hit.before}${hit.match}${hit.after}`}
          style={({ pressed }) => ({ gap: 3, paddingVertical: 13, borderBottomColor: c.line, borderBottomWidth: i < hits.hits.length - 1 ? 1 : 0, opacity: pressed ? 0.6 : 1 })}>
          <Text style={[ui.tiny, { color: c.muted }]}>{dayName(hit.talk.start, now)}{midnight(hit.talk.start) === midnight(now) ? `, ${clock(hit.at)}` : ""}</Text>
          <Text numberOfLines={2} style={[ui.said, { lineHeight: 26, color: c.ink }]}>{hit.talk.title}</Text>
          <Text numberOfLines={2} style={[ui.small, { color: c.muted }]}>{hit.before}<Text style={{ fontFamily: "Medium", color: c.ink, backgroundColor: c.mark }}>{hit.match}</Text>{hit.after}</Text>
        </Pressable>)}
      </View>}
      {!!typed && desktop?.query === typed && <View>
        <Text style={[ui.section, { color: c.muted, paddingBottom: 2 }]}>{desktop.saved ? "Saved web transcripts · offline" : "On the web app"}</Text>
        {!desktop.hits.length && <Text style={[ui.small, { color: c.muted }]}>No matches</Text>}
        {desktop.hits.map((hit, i) => <Pressable key={`${hit.day}-${hit.id ?? hit.start}-${i}`} accessibilityRole="button"
          onPress={() => { Keyboard.dismiss(); open(hit.start); }} style={{ gap: 3, paddingVertical: 13, borderBottomColor: c.line, borderBottomWidth: 1 }}>
          <Text style={[ui.tiny, { color: c.muted }]}>{dayName(hit.start, now)}, {clock(hit.start)}</Text>
          <Text numberOfLines={3} style={[ui.said, { color: c.ink }]}>{hit.text}</Text>
        </Pressable>)}
      </View>}
    </ScrollView>
  </View>;
}
