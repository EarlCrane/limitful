/** The second tab: find what was said. A question typed here is handed to the Ask tab. */

import Feather from "@expo/vector-icons/Feather";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { type Colours, IconButton, Star, ui } from "./brand";
import { clock, dayName, midnight } from "./dates";
import type { Hit } from "./talks";
import { failed, type Library } from "./useLibrary";

export function Search({ library, colours: c, now, open, ask }: { library: Library; colours: Colours; now: number; open(at: number): void; ask(question: string): void }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ query: string; hits: Hit[] } | null>(null);
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const { linked, version } = library;
  const typed = query.trim();

  useEffect(() => {
    if (!typed) return setHits(null);
    let active = true;
    const timer = setTimeout(() => {
      library.search(typed).then((found) => { if (active) setHits({ query: typed, hits: found }); }).catch(failed);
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
        <Text style={[ui.small, { color: c.muted, textAlign: "center" }]}>Type a name or a word. This looks through every transcript on this phone, without a connection.</Text>
      </View>}
      {!!typed && <Pressable accessibilityRole="button" accessibilityLabel={`Ask: ${typed}`} onPress={() => { Keyboard.dismiss(); ask(typed); }} style={({ pressed }) => [ui.row, { minHeight: 48, paddingHorizontal: 16, borderRadius: 18, backgroundColor: c.wash, opacity: pressed ? 0.7 : 1 }]}>
        <Feather name="message-circle" size={18} color={c.accent} /><Text numberOfLines={1} style={[ui.section, { flex: 1, color: c.accent }]}>Ask “{typed}”</Text><Feather name="arrow-right" size={18} color={c.accent} />
      </Pressable>}
      {!!typed && hits && <View>
        <Text style={[ui.section, { color: c.muted, paddingBottom: 2 }]}>{hits.hits.length ? "On this phone" : "Nothing found on this phone"}</Text>
        {hits.hits.map((hit, i) => <Pressable key={`${hit.talk.start}-${hit.talk.id}`} accessibilityRole="button" onPress={() => { Keyboard.dismiss(); open(hit.at); }}
          accessibilityLabel={`${hit.talk.title}. ${dayName(hit.talk.start, now)}. ${hit.before}${hit.match}${hit.after}`}
          style={({ pressed }) => ({ gap: 3, paddingVertical: 13, borderBottomColor: c.line, borderBottomWidth: i < hits.hits.length - 1 ? 1 : 0, opacity: pressed ? 0.6 : 1 })}>
          <Text style={[ui.tiny, { color: c.muted }]}>{dayName(hit.talk.start, now)}{midnight(hit.talk.start) === midnight(now) ? `, ${clock(hit.at)}` : ""}</Text>
          <Text numberOfLines={2} style={[ui.said, { lineHeight: 26, color: c.ink }]}>{hit.talk.title}</Text>
          <Text numberOfLines={2} style={[ui.small, { color: c.muted }]}>{hit.before}<Text style={{ fontFamily: "Medium", color: c.ink, backgroundColor: c.mark }}>{hit.match}</Text>{hit.after}</Text>
        </Pressable>)}
      </View>}
    </ScrollView>
  </View>;
}
