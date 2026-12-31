/** The third tab: what you were heard to say you would do, and what you wrote down yourself. */

import { useState } from "react";
import { Keyboard, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { Reminder } from "./archive";
import { type Colours, forest, gold, IconButton, Solid, Star, ui } from "./brand";
import { Tick } from "./Conversation";
import { dayName, midnight } from "./dates";
import { ours } from "./talks";
import { failed, type Library } from "./useLibrary";

export function Reminders({ library, colours: c, now, open }: { library: Library; colours: Colours; now: number; open(at: number): void }) {
  const [text, setText] = useState("");
  const { local, linked, tasks } = library;
  const today = midnight(now);
  const heard = library.reminders.filter((item) => item.status !== "done");
  const groups: [string, Reminder[]][] = [
    ["Heard today", heard.filter((item) => (item.start ?? 0) >= today)],
    ["Heard earlier", heard.filter((item) => (item.start ?? 0) < today)],
    ["Done", library.reminders.filter((item) => item.status === "done").slice(0, 10)],
  ];
  const left = heard.length + tasks.filter((task) => !task.done).length;
  const add = () => {
    if (!local || !text.trim()) return;
    local.library.add(text).then(() => { setText(""); Keyboard.dismiss(); library.redraw(); }).catch(failed);
  };
  const line = (key: string, words: string, done: boolean, last: boolean, toggle: () => Promise<unknown>, under?: { label: string; press?(): void }, remove?: () => void) =>
    <View key={key} style={{ flexDirection: "row", alignItems: "flex-start", gap: 14, paddingVertical: 13, borderBottomColor: c.line, borderBottomWidth: last ? 0 : 1 }}>
      <Pressable accessibilityRole="checkbox" accessibilityLabel={words} accessibilityState={{ checked: done }} hitSlop={10} onPress={() => { toggle().then(library.redraw).catch(failed); }}>
        <Tick on={done} size={26} edge={c.box} />
      </Pressable>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={[ui.said, { lineHeight: 26, color: done ? c.muted : c.ink, textDecorationLine: done ? "line-through" : "none" }]}>{words}</Text>
        {under && (under.press ? <Pressable accessibilityRole="button" accessibilityLabel={`Open ${under.label}`} hitSlop={8} onPress={under.press} style={[ui.row, { gap: 6 }]}>
          <Solid name="play" size={11} colour={c.accent} /><Text numberOfLines={1} style={[ui.tiny, { flexShrink: 1, fontFamily: "Medium", color: c.accent }]}>{under.label}</Text>
        </Pressable> : <Text style={[ui.tiny, { color: c.muted }]}>{under.label}</Text>)}
      </View>
      {remove && <IconButton icon="trash-2" size={17} across={28} label={`Remove ${words}`} color={c.muted} onPress={remove} />}
    </View>;

  return <View style={[ui.page, { flex: 1 }]}>
    <View style={[ui.between, { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 14 }]}>
      <Text accessibilityRole="header" style={[ui.title, { color: c.ink }]}>Reminders</Text>
      {left > 0 && <Text style={[ui.small, { color: c.muted }]}>{left} open</Text>}
    </View>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, gap: 16, paddingHorizontal: 20, paddingBottom: 12 }}>
      {!tasks.length && !library.reminders.length && <View style={[ui.center, { flex: 1, gap: 12, padding: 20 }]}>
        <Star size={48} />
        <Text style={[ui.heading, { fontSize: 24, lineHeight: 30, color: c.ink }]}>Nothing to remember</Text>
        <Text style={[ui.small, { color: c.muted, textAlign: "center" }]}>{linked ? "What you say you will do shows up here once your computer has heard it. Or add one below."
          : library.claude ? "What you say you will do shows up here once Claude has written up the conversation. Or add one below."
          : "Add one below. With a Claude key in Settings, or the web app linked, what you say you will do shows up here too."}</Text>
      </View>}
      {groups.slice(0, 2).map((group) => section(...group))}
      {tasks.length > 0 && <View>
        <Text style={[ui.section, { color: c.muted }]}>Added by you</Text>
        {tasks.map((task, i) => line("t" + task.id, task.text, !!task.done, i === tasks.length - 1, () => local!.library.toggle(task.id),
          task.done ? { label: task.done_ms ? `Done ${dayName(task.done_ms, now).replace(/^(Today|Yesterday)$/, (word) => word.toLowerCase())}` : "Done" }
            : task.made_ms ? { label: dayName(task.made_ms, now) } : undefined,
          task.done ? () => { local!.library.remove(task.id).then(library.redraw).catch(failed); } : undefined))}
      </View>}
      {section(...groups[2])}
    </ScrollView>
    <View style={{ paddingHorizontal: 12, paddingBottom: 10 }}>
      <View style={[ui.row, { minHeight: 52, paddingLeft: 18, paddingRight: 6, borderWidth: 1, borderRadius: 26, borderColor: c.line, backgroundColor: c.panel }]}>
        <TextInput value={text} onChangeText={setText} placeholder="Add a reminder" placeholderTextColor={c.muted} accessibilityLabel="Add a reminder" returnKeyType="done"
          onSubmitEditing={add} style={{ flex: 1, minHeight: 48, fontFamily: "Outfit", fontSize: 17, color: c.ink }} />
        <IconButton icon="plus" label="Add" across={40} color={forest} fill={gold} disabled={!text.trim()} onPress={add} />
      </View>
    </View>
  </View>;

  function section(title: string, items: Reminder[]) {
    return items.length ? <View key={title}>
      <Text style={[ui.section, { color: c.muted }]}>{title}</Text>
      {items.map((item, i) => {
        const at = item.line?.start ?? item.start;
        return line("r" + item.id, item.text, item.status === "done", i === items.length - 1, () => library.tick(item),
          { label: item.from, press: at ? () => open(at) : undefined }, ours(item.id) ? () => { library.dismiss(item).catch(failed); } : undefined);
      })}
    </View> : null;
  }
}
