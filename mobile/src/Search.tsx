/** The second tab: find what was said, and ask about it, where there is a computer linked or a Claude key. */

import Feather from "@expo/vector-icons/Feather";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { Answer } from "./archive";
import { Button, type Colours, IconButton, Solid, Star, ui } from "./brand";
import { clock, dayName, midnight } from "./dates";
import type { Hit } from "./talks";
import { plain } from "./words";
import { failed, type Library } from "./useLibrary";

export function Search({ library, colours: c, now, open, setUp }: { library: Library; colours: Colours; now: number; open(at: number): void; setUp?(): void }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ query: string; hits: Hit[] } | null>(null);
  const [answer, setAnswer] = useState<{ query: string; answer: Answer | null; step?: string; problem?: string } | null>(null);
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const { linked, version } = library, asks = !!linked || library.claude;
  const typed = query.trim();

  useEffect(() => {
    if (!typed) return setHits(null);
    let active = true;
    const timer = setTimeout(() => {
      library.search(typed).then((found) => { if (active) setHits({ query: typed, hits: found }); }).catch(failed);
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [typed, linked, version]);

  const ask = async () => {
    if (!asks || !typed) return;
    Keyboard.dismiss();
    setAnswer({ query: typed, answer: null });
    const finish = (next: Partial<NonNullable<typeof answer>>) => setAnswer((was) => was?.query === typed ? { ...was, ...next } : was);
    try {
      finish({ answer: await library.ask(typed, (step) => finish({ step })) });
    } catch (error) {
      finish({ problem: error instanceof Error ? error.message : String(error) });
    }
  };
  const asked = answer?.query === typed && typed ? answer : null;
  // The answer names its sources in brackets; they are the buttons under it.
  const sources = Object.values(asked?.answer?.lines ?? {}).filter((line) => line.start).slice(0, 6);
  const day = (ms: number) => midnight(ms) === midnight(now) ? `${clock(ms)} today` : new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" });

  return <View style={[ui.page, { flex: 1 }]}>
    <View style={{ gap: 12, paddingHorizontal: 20, paddingTop: 4, paddingBottom: 16 }}>
      <Text accessibilityRole="header" style={[ui.title, { color: c.ink }]}>Search</Text>
      <View style={[ui.row, { minHeight: 52, paddingLeft: 16, paddingRight: 4, borderWidth: 1.5, borderRadius: 18, borderColor: typed ? c.accent : c.line, backgroundColor: c.panel }]}>
        <Feather name="search" size={20} color={c.muted} />
        <TextInput ref={field} value={query} onChangeText={setQuery} placeholder={asks ? "Find words, or ask a question" : "Find what was said"} placeholderTextColor={c.muted}
          accessibilityLabel="Search your Lifelog" returnKeyType="search" autoCorrect={false} onSubmitEditing={() => { ask(); }}
          style={{ flex: 1, minHeight: 48, fontFamily: "Outfit", fontSize: 17, color: c.ink }} />
        {!!query && <IconButton icon="x" label="Clear search" color={c.muted} onPress={() => { setQuery(""); field.current?.focus(); }} />}
      </View>
    </View>
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ gap: 18, paddingHorizontal: 20, paddingBottom: 20 }}>
      {!typed && <View style={[ui.center, { gap: 12, paddingTop: 48, paddingHorizontal: 20 }]}>
        <Star size={48} />
        <Text style={[ui.small, { color: c.muted, textAlign: "center" }]}>{linked ? "Type a word to look on this phone. Ask a question and your computer answers it from your conversations."
          : library.claude ? "Type a word to look on this phone. Ask a question and Claude answers it from your conversations."
          : "Type a name or a word. This looks through every transcript on this phone, without a connection."}</Text>
        {!asks && setUp && <Button look="quiet" label="Ask questions with Claude" colours={c} onPress={setUp} />}
      </View>}
      {!!typed && asks && !asked && <Pressable accessibilityRole="button" onPress={ask} style={({ pressed }) => [ui.row, { minHeight: 48, paddingHorizontal: 16, borderRadius: 18, backgroundColor: c.wash, opacity: pressed ? 0.7 : 1 }]}>
        <Star size={17} /><Text style={[ui.section, { flex: 1, color: c.accent }]}>{linked ? "Ask your computer" : "Ask Claude"}</Text><Feather name="arrow-right" size={18} color={c.accent} />
      </Pressable>}
      {asked && <View accessibilityLiveRegion="polite" style={{ gap: 11, padding: 16, borderRadius: 22, backgroundColor: c.wash }}>
        <View style={[ui.row, { gap: 7 }]}>
          <Star size={17} /><Text numberOfLines={1} style={{ flexShrink: 1, fontFamily: "Semi", fontSize: 14, lineHeight: 18, color: c.accent }}>{asked.answer || asked.problem ? "Answer" : asked.step ?? (linked ? "Asking your computer" : "Asking Claude")}</Text>
          {!asked.answer && !asked.problem && <ActivityIndicator size="small" color={c.accent} />}
        </View>
        {!!asked.problem && <Text style={[ui.small, { color: c.ink }]}>{asked.problem}</Text>}
        {asked.answer && <Text selectable style={[ui.said, { color: c.ink }]}>{plain(asked.answer.answer)}</Text>}
        {sources.length > 0 && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {sources.map((line, i) => <Pressable key={i} accessibilityRole="button" accessibilityLabel={`Open ${day(line.start)}: ${line.text.slice(0, 80)}`} onPress={() => open(line.start)}
            style={({ pressed }) => [ui.row, { gap: 7, minHeight: 36, paddingHorizontal: 13, borderRadius: 18, backgroundColor: c.bg, opacity: pressed ? 0.6 : 1 }]}>
            <Solid name="play" size={12} colour={c.accent} /><Text style={[ui.section, { color: c.accent }]}>{day(line.start)}</Text>
          </Pressable>)}
        </View>}
      </View>}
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
