/** The third tab: questions about what was said, answered as a conversation, and the page of earlier ones. */

import Feather from "@expo/vector-icons/Feather";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Keyboard, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { type By, type Chat, chats, computerCan, type Turn } from "./chats";
import { Button, Card, type Colours, forest, gold, IconButton, Solid, Star, ui } from "./brand";
import { clock, dayName, midnight } from "./dates";
import { Page } from "./Preferences";
import { failed, type Library } from "./useLibrary";
import { plain } from "./words";

const IDEAS = ["What did I say I would do?", "What did I talk about yesterday?", "Anything interesting happen last week?"];
const WHO: Record<By, string> = { phone: "Claude, from this phone", computer: "Your computer" };

/** A question on its way, or one that came to nothing. */
type Going = { question: string; by: By; step: string; problem?: string };

export function Ask({ library, colours: c, now, chat, setChat, handed, open, demo, shown, chats: list, claude, web, speech }: {
  library: Library; colours: Colours; now: number; chat: number | null; setChat(chat: number | null): void; handed: { question: string } | null;
  open(at: number): void; demo: boolean; shown: boolean; chats(): void; claude(): void; web(): void; speech(): void;
}) {
  const [text, setText] = useState("");
  const [kept, setKept] = useState<{ chat: number; turns: Turn[]; computer: boolean } | null>(null);
  const [going, setGoing] = useState<Going | null>(null);
  const [any, setAny] = useState(false);
  const stop = useRef<AbortController | null>(null);
  const page = useRef<ComponentRef<typeof ScrollView>>(null), wanted = useRef<number | null>(null);
  const { local, linked, version, answers } = library;
  const mine = kept && kept.chat === chat ? kept : null, turns = mine?.turns ?? [];
  const busy = !!going && !going.problem;
  // The computer has read only what was asked there.
  const stuck = answers === "computer" && !!mine && !mine.computer;

  const read = async (id: number) => {
    wanted.current = id;
    const [found, computer] = await Promise.all([chats(local!.db).turns(id), computerCan(local!, linked, id)]);
    if (wanted.current !== id) return;
    // The last of it went with a recording that was deleted.
    if (!found.length) return setChat(null);
    setKept({ chat: id, turns: found, computer });
  };
  useEffect(() => { if (local && chat !== null) read(chat).catch(failed); }, [local, linked, chat, version]);
  useEffect(() => { if (local && shown) chats(local.db).list().then((all) => setAny(all.length > 0)).catch(failed); }, [local, shown, chat, version]);
  useEffect(() => { if (!stop.current) setGoing(null); }, [chat]);
  useEffect(() => () => stop.current?.abort(), []);

  const ask = async (typed: string, by: By | null = answers, into = chat) => {
    const question = typed.trim();
    if (!question || !by || stop.current) return;
    Keyboard.dismiss();
    setText("");
    const mine = stop.current = new AbortController();
    setGoing({ question, by, step: by === "phone" ? "Claude is looking" : "Reaching your computer" });
    try {
      const id = await library.ask({ chat: into, question, by, signal: mine.signal, step: (step) => setGoing((was) => was && { ...was, step }) });
      await read(id);
      setChat(id);
      setGoing(null);
    } catch (error) {
      if (mine.signal.aborted) { setGoing(null); setText((was) => was || question); }
      else setGoing((was) => was && { ...was, problem: error instanceof Error ? error.message : String(error) });
    } finally {
      stop.current = null;
    }
  };
  // A question from Search begins a chat. Without anyone to answer, or with one on its way, it waits to be sent.
  useEffect(() => {
    if (!handed) return;
    if (stop.current || !answers) return setText(handed.question);
    setChat(null);
    ask(handed.question, answers, null);
  }, [handed]);
  const fresh = () => { setGoing(null); setChat(null); setText(""); };

  const empty = !turns.length && !going;
  const nothing = library.days?.length === 0;
  // Sound alone cannot be asked about.
  const silent = answers === "phone" && !linked && !library.speech.on && library.totals.untold > 0;
  const other: By | null = !going?.problem ? null : going.by === "phone" ? (linked && (chat === null || mine?.computer) ? "computer" : null) : library.claude ? "phone" : null;
  const toLatest = (y: number) => page.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });

  return <View style={[ui.page, { flex: 1 }]}>
    <View style={[ui.between, { minHeight: 52, paddingLeft: 20, paddingRight: 14, paddingTop: 4, paddingBottom: 4 }]}>
      <Text accessibilityRole="header" style={[ui.title, { color: c.ink }]}>Ask</Text>
      <View style={[ui.row, { gap: 8 }]}>
        {any && <IconButton icon="clock" label="Earlier chats" color={c.accent} fill={c.wash} disabled={busy} onPress={list} />}
        {(turns.length > 0 || !!going) && <IconButton icon="plus" label="New chat" color={c.accent} fill={c.wash} disabled={busy} onPress={fresh} />}
      </View>
    </View>
    {answers && <Pressable accessibilityRole="button" accessibilityLabel={`${answers === "phone" ? "Claude answers, from this phone" : "Your computer answers"}. Change`} onPress={answers === "phone" ? claude : web} hitSlop={8}
      style={({ pressed }) => [ui.row, { gap: 7, alignSelf: "flex-start", paddingHorizontal: 20, paddingBottom: 14, opacity: pressed ? 0.6 : 1 }]}>
      <Feather name={answers === "phone" ? "smartphone" : "monitor"} size={15} color={c.muted} />
      <Text style={[ui.small, { color: c.muted }]}>{answers === "phone" ? "Claude answers, from this phone" : "Your computer answers"}</Text>
      <Feather name="chevron-right" size={15} color={c.muted} />
    </Pressable>}
    <ScrollView ref={page} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ flexGrow: 1, gap: 26, paddingHorizontal: 20, paddingBottom: 20 }}>
      {empty && <View style={[ui.center, { flex: 1, gap: 14, paddingVertical: 20 }]}>
        <Star size={48} />
        <Text style={[ui.heading, { fontSize: 24, lineHeight: 30, color: c.ink, textAlign: "center" }]}>{answers ? "Ask about anything you heard" : "Ask needs someone to answer"}</Text>
        <Text style={[ui.small, { color: c.muted, textAlign: "center" }]}>{demo && !answers ? "You are looking at sample recordings. Set up the app to ask about your own."
          : !answers ? "Claude can answer from this phone, with your own key from Anthropic. Or your computer can, if you run the Limitful web app on it."
          : nothing ? "There is nothing recorded yet. Once there is, ask what was said, what you agreed to, or when something came up."
          : "What was said, what you agreed to, when something came up. Each answer links to the moments it came from."}</Text>
        {!answers && !demo && <View style={{ alignSelf: "stretch", gap: 10, paddingTop: 8 }}>
          <Button label="Add a Claude key" colours={c} onPress={claude} />
          <Button look="quiet" label="Link my computer" colours={c} onPress={web} />
        </View>}
        {!!answers && silent && <Card colours={c}><View style={{ gap: 12, padding: 16 }}>
          <Text style={[ui.small, { color: c.ink }]}>Your recordings are sound only so far. Turn speech into text, so there are words to look through.</Text>
          <Button look="quiet" label="Speech into text" colours={c} onPress={speech} />
        </View></Card>}
        {!!answers && !silent && !nothing && <View style={{ alignSelf: "stretch", gap: 8, paddingTop: 8 }}>
          {IDEAS.map((idea) => <Pressable key={idea} accessibilityRole="button" onPress={() => { ask(idea); }}
            style={({ pressed }) => [ui.row, { minHeight: 48, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 18, backgroundColor: c.wash, opacity: pressed ? 0.7 : 1 }]}>
            <Text style={[ui.section, { flex: 1, color: c.accent }]}>{idea}</Text><Feather name="arrow-up" size={17} color={c.accent} />
          </Pressable>)}
        </View>}
      </View>}
      {turns.map((turn, i) => <View key={turn.id} onLayout={i === turns.length - 1 && !going ? ({ nativeEvent: { layout } }) => toLatest(layout.y) : undefined} style={{ gap: 14 }}>
        <Question words={turn.question} c={c} />
        <Answered turn={turn} c={c} now={now} open={open} />
      </View>)}
      {going && <View onLayout={({ nativeEvent: { layout } }) => toLatest(layout.y)} style={{ gap: 14 }}>
        <Question words={going.question} c={c} />
        {!going.problem ? <View accessibilityLiveRegion="polite" style={[ui.row, { gap: 9 }]}>
          <Star size={17} /><Text numberOfLines={2} style={[ui.section, { flexShrink: 1, color: c.accent }]}>{going.step}</Text><ActivityIndicator size="small" color={c.accent} />
        </View> : <View accessibilityRole="alert" style={{ gap: 12, padding: 16, borderRadius: 22, borderWidth: 1, borderColor: c.line, backgroundColor: c.panel }}>
          <Text style={[ui.small, { color: c.ink }]}>{going.problem}</Text>
          <Button look="quiet" icon="rotate-cw" label="Try again" colours={c} onPress={() => { ask(going.question, going.by); }} />
          {other && <Button look="quiet" label={other === "computer" ? "Ask my computer instead" : "Ask Claude from this phone"} colours={c} onPress={() => { ask(going.question, other); }} />}
          {going.by === "computer" && !library.claude && <Button look="quiet" label="Let this phone answer" colours={c} onPress={claude} />}
        </View>}
      </View>}
    </ScrollView>
    {!!answers && (stuck && !busy ? <View style={{ gap: 10, paddingHorizontal: 20, paddingBottom: 12 }}>
      <Text style={[ui.small, { color: c.muted, textAlign: "center" }]}>Claude answered this chat from this phone, so your computer can’t follow on from it.</Text>
      <Button look="quiet" label="Start a new chat" colours={c} onPress={fresh} />
    </View> : <View style={{ paddingHorizontal: 12, paddingBottom: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 10, minHeight: 52, paddingLeft: 18, paddingRight: 6, borderWidth: 1, borderRadius: 26, borderColor: c.line, backgroundColor: c.panel }}>
        <TextInput value={text} onChangeText={setText} multiline submitBehavior="blurAndSubmit" placeholder={turns.length ? "Ask a follow-up" : "Ask a question"} placeholderTextColor={c.muted}
          accessibilityLabel="Your question" returnKeyType="send" maxLength={4000} onSubmitEditing={() => { ask(text); }}
          style={{ flex: 1, minHeight: 50, maxHeight: 130, paddingTop: 14, paddingBottom: 13, fontFamily: "Outfit", fontSize: 17, lineHeight: 22, color: c.ink }} />
        <View style={{ paddingBottom: 5 }}>
          {busy ? <IconButton icon="square" size={16} label="Stop" across={40} color={c.accent} fill={c.wash} onPress={() => stop.current?.abort()} />
            : <IconButton icon="arrow-up" label="Send" across={40} color={forest} fill={gold} disabled={!text.trim()} onPress={() => { ask(text); }} />}
        </View>
      </View>
    </View>)}
  </View>;
}

function Question({ words, c }: { words: string; c: Colours }) {
  return <View style={{ alignSelf: "flex-end", maxWidth: "86%", paddingHorizontal: 16, paddingVertical: 11, borderRadius: 20, borderBottomRightRadius: 6, backgroundColor: c.wash }}>
    <Text selectable style={[ui.copy, { lineHeight: 23, color: c.ink }]}>{words}</Text>
  </View>;
}

/** An answer, who gave it, and the moments it came from as buttons. */
function Answered({ turn, c, now, open }: { turn: Turn; c: Colours; now: number; open(at: number): void }) {
  const sources = Object.values(turn.lines).filter((line) => line.start).slice(0, 6);
  const day = (ms: number) => midnight(ms) === midnight(now) ? `${clock(ms)} today` : new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" });
  return <View style={{ gap: 11 }}>
    <View style={[ui.row, { gap: 7 }]}><Star size={17} /><Text style={{ fontFamily: "Semi", fontSize: 14, lineHeight: 18, color: c.accent }}>{WHO[turn.by]}</Text></View>
    <Text selectable style={[ui.said, { color: c.ink }]}>{plain(turn.answer)}</Text>
    {sources.length > 0 && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {sources.map((line, i) => <Pressable key={i} accessibilityRole="button" accessibilityLabel={`Open ${day(line.start)}: ${line.text.slice(0, 80)}`} onPress={() => open(line.start)}
        style={({ pressed }) => [ui.row, { gap: 7, minHeight: 36, paddingHorizontal: 13, borderRadius: 18, backgroundColor: c.wash, opacity: pressed ? 0.6 : 1 }]}>
        <Solid name="play" size={12} colour={c.accent} /><Text style={[ui.section, { color: c.accent }]}>{day(line.start)}</Text>
      </Pressable>)}
    </View>}
  </View>;
}

export function Chats({ library, colours: c, now, back, choose, gone }: { library: Library; colours: Colours; now: number; back(): void; choose(chat: number): void; gone(chat: number): void }) {
  const [list, setList] = useState<Chat[] | null>(null);
  const { local } = library;
  const load = () => { if (local) chats(local.db).list().then(setList).catch(failed); };
  useEffect(load, [local]);
  const remove = (chat: Chat) => Alert.alert("Delete this chat?", "It is deleted from this phone. If your computer answered it, the copy there stays.", [
    { text: "Cancel", style: "cancel" },
    { text: "Delete", style: "destructive", onPress: () => { chats(local!.db).remove(chat.id).then(() => { gone(chat.id); load(); }).catch(failed); } }]);
  return <Page title="Earlier chats" about="Kept on this phone." colours={c} back={back}>
    {list?.length === 0 && <Text style={[ui.small, { color: c.muted }]}>No chats yet.</Text>}
    {!!list?.length && <Card colours={c}>
      {list.map((chat, i) => <View key={chat.id} style={[ui.row, { gap: 4, paddingRight: 8, borderBottomWidth: i < list.length - 1 ? 1 : 0, borderBottomColor: c.line }]}>
        <Pressable accessibilityRole="button" onPress={() => choose(chat.id)} style={({ pressed }) => ({ flex: 1, gap: 3, paddingLeft: 16, paddingVertical: 13, opacity: pressed ? 0.6 : 1 })}>
          <Text numberOfLines={2} style={[ui.label, { color: c.ink }]}>{chat.title}</Text>
          <Text style={[ui.tiny, { color: c.muted }]}>{dayName(chat.used, now)}{midnight(chat.used) === midnight(now) ? `, ${clock(chat.used)}` : ""}{chat.total > 1 ? ` · ${chat.total} questions` : ""}</Text>
        </Pressable>
        <IconButton icon="trash-2" size={17} label={`Delete ${chat.title}`} color={c.muted} onPress={() => remove(chat)} />
      </View>)}
    </Card>}
  </Page>;
}
