import Feather from "@expo/vector-icons/Feather";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { Brand, Button, forest, gold, IconButton, pale, paper, Signal, ui, type Colours, type IconName } from "./brand";
import { Calendar, Timeline } from "./Timeline";
import { clock, displayDay, midnight } from "./dates";
import { Player } from "./Player";
import { computerLine, pendantLine } from "./words";
import { Paths } from "expo-file-system";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, BackHandler, Keyboard, KeyboardAvoidingView, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { archive, type Hit, type Reminder, type Snapshot, STARS_SHOWN } from "./archive";
import { calendar as merged, type Calendar as Day, dayKey, fold, type Group, groups, type Line, onlyHere, overlaps,
  type Star, starredLine, starsOf } from "./day";
import type { Status } from "./engine";
import type { Clip, Task } from "./library";
import { install, installed, transcribe } from "./media";
import { openQueue } from "./queue";
import type { Saved } from "./settings";
import { shareAudio, shareText } from "./share";

const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const failed = (e: unknown) => Alert.alert("Limitful", message(e));
type Local = Awaited<ReturnType<typeof openQueue>>;
type Tab = "Lifelog" | "Reminders" | "Archive" | "Ask";

const icons: Record<Tab, IconName> = { Lifelog: "book-open", Reminders: "check-circle", Archive: "archive", Ask: "message-circle" };

type Props = { colours: Colours; saved: Saved; change(next: Saved): void; status: Status | null; settings(): void; web(): void };

export function Lifelog({ colours: c, saved, change, status, settings, web }: Props) {
  const insets = useSafeAreaInsets();
  const [local, setLocal] = useState<Local>();
  const [tab, setTab] = useState<Tab>("Lifelog");
  const [query, setQuery] = useState("");
  const [dates, setDates] = useState<Day[]>([]);
  const [chosen, setChosen] = useState<number>();
  const [searching, setSearching] = useState(false);
  const [autoplay, setAutoplay] = useState(false);
  const [editing, setEditing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [limit, setLimit] = useState(50);
  const [clips, setClips] = useState<Clip[]>([]);
  const [selected, select] = useState<Clip>();
  const [title, setTitle] = useState("");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [days, setDays] = useState<{ day: string; saved: boolean }[]>([]);
  // What is saved of one day, and which day that is, so one date never shows another's words.
  const [loadedDay, setLoadedDay] = useState<{ day: string; data: Snapshot }>();
  const [talk, setTalk] = useState("");
  const [found, setFound] = useState<{ q: string; hits: Hit[]; saved: boolean }>();
  const [seek, setSeek] = useState(0); // a found line, to open its conversation once its day is in
  const [unfolded, setUnfolded] = useState("");
  const [starring, setStarring] = useState(false); // the list of every starred moment
  const [starList, setStarList] = useState<{ stars: Star[]; saved: boolean }>();
  const [starredOnly, setStarredOnly] = useState(false);
  const [starTrouble, setStarTrouble] = useState("");
  const [waiting, setWaiting] = useState<Set<number>>(new Set());
  const [day, setDay] = useState("");
  const [unread, setUnread] = useState("");
  const [answer, setAnswer] = useState<Awaited<ReturnType<ReturnType<typeof archive>["ask"]>>>();
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState("");
  const [speech, setSpeech] = useState("");
  const [refresh, reload] = useState(0);
  const [pass, sync] = useState(0);
  const [version, update] = useState(0);
  const redraw = () => reload(n => n + 1);
  const again = () => sync(n => n + 1);
  const linked = useMemo(() => local && saved.token ? archive(local.db, saved.address, saved.token) : null,
    [local, saved.address, saved.token]);
  const tabs: Tab[] = saved.token ? ["Lifelog", "Reminders", "Archive", "Ask"] : ["Lifelog", "Reminders"];

  useEffect(() => {
    openQueue().then(setLocal).catch(failed);
    const sub = AppState.addEventListener("change", state => { if (state === "active") again(); });
    const timer = setInterval(() => { if (AppState.currentState === "active") again(); }, 60000);
    return () => { sub.remove(); clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (status?.received && status.received % 25 === 0) redraw();
  }, [status?.received]);
  useEffect(() => {
    if (!linked) {
      setDays([]); setReminders([]); setLoadedDay(undefined); setTalk(""); setStarring(false); setStarList(undefined); setAnswer(undefined); setDay(""); setNotice("");
      if (tab === "Archive" || tab === "Ask") setTab("Lifelog");
      return;
    }
    let active = true;
    linked.refresh(() => active, () => update(v => v + 1)).then(async () => {
      if (active && saved.restore && local) {
        await linked.restore(local.restore, () => active && AppState.currentState === "active" && Paths.availableDiskSpace > 1024 ** 3);
      }
      if (active) setNotice("");
    }).catch(e => { if (active) setNotice("Showing saved data. " + message(e)); })
      .finally(() => { if (active) update(v => v + 1); });
    return () => { active = false; };
  }, [linked, pass, saved.restore]);
  useEffect(() => {
    if (!local) return;
    let active = true;
    (async () => {
      const calendar = merged(await local.library.dates(), linked ? await linked.listing() ?? [] : []);
      const current = chosen ?? midnight(calendar[0]?.start ?? Date.now());
      // A day shown with the computer's words needs all of its recordings, to know which are left over.
      const whole = linked && !query.trim();
      const rows = await local.library.clips(tab === "Lifelog" ? query.trim() : "", whole ? 2000 : limit, current);
      const unsent = await local.library.unsent();
      if (!active) return;
      setDates(calendar); setClips(rows); setWaiting(unsent); setLoaded(true);
      select(prev => rows.find(row => row.id === prev?.id) ?? prev);
      const list = await local.library.tasks();
      if (active) setTasks(list);
      if (!linked) return;
      const [dates, items] = await Promise.all([
        linked.days(tab === "Archive" ? query.trim() : ""), linked.reminders(),
      ]);
      if (active) { setDays(dates); setReminders(items); }
    })().catch(failed);
    return () => { active = false; };
  }, [local, linked, refresh, version, tab, query, limit, day, chosen, status?.lastSyncMs, pass]);

  const running = useRef(false);
  const enabled = useRef(saved.speech);
  useEffect(() => {
    enabled.current = saved.speech;
    return () => { enabled.current = false; };
  }, [saved.speech]);
  useEffect(() => {
    if (!saved.speech || running.current || !installed()) return;
    running.current = true;
    setSpeech("Transcribing on this phone…");
    transcribe(() => enabled.current, redraw).then(skipped => setSpeech(skipped ?
      skipped + (skipped === 1 ? " recording" : " recordings") + " could not be transcribed." : "")).catch(e => setSpeech(message(e)))
      .finally(() => { running.current = false; });
  }, [saved.speech, status?.lastSyncMs, pass, version]);

  // Android's back button closes what is open before it leaves the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (editing) setEditing(false);
      else if (selected) select(undefined);
      else if (talk) setTalk("");
      else if (day) setDay("");
      else if (starring) setStarring(false);
      else if (searching) { setSearching(false); setQuery(""); }
      else if (tab !== "Lifelog") show("Lifelog");
      else return false;
      return true;
    });
    return () => sub.remove();
  }, [editing, selected, talk, day, starring, searching, tab]);

  const current = chosen ?? midnight(dates[0]?.start ?? Date.now());
  const choose = (ms: number) => { setChosen(ms); setLimit(50); setTalk(""); setStarredOnly(false); setSeek(0); };
  // The day whose words are wanted from the computer: the Lifelog's date, or the one open in Archive.
  const wanted = !linked ? "" : tab === "Archive" ? day : tab === "Lifelog" && !query.trim() && loaded ? dayKey(current) : "";
  const snapshot = loadedDay?.day === wanted ? loadedDay.data : undefined;
  const parts = useMemo(() => snapshot ? groups(snapshot.lines, snapshot.talks) : [], [snapshot]);
  const opened = parts.find(part => part.key === talk);
  // What is saved straight away, then what the computer has now.
  useEffect(() => {
    setUnread("");
    if (!linked || !wanted) return;
    let active = true;
    const put = (data: Snapshot) => { if (active) setLoadedDay({ day: wanted, data }); };
    (async () => {
      const saved = await linked.day(wanted);
      if (saved) put(saved);
      put(await linked.open(wanted));
      if (active) redraw();
    })().catch(e => { if (active) setUnread("Could not load this day. " + message(e)); });
    return () => { active = false; };
  }, [linked, wanted, version]);
  // Searching the Lifelog asks the computer too, once the typing pauses.
  const sought = linked && tab === "Lifelog" ? query.trim() : "";
  useEffect(() => {
    if (!linked || !sought) return;
    let active = true;
    const timer = setTimeout(() => {
      linked.search(sought).then(result => { if (active) setFound({ q: sought, ...result }); }).catch(failed);
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [linked, sought]);
  useEffect(() => {
    if (!linked || !starring) return;
    let active = true;
    setStarTrouble("");
    linked.starred().then(result => { if (active) setStarList(result); })
      .catch(e => { if (active) setStarTrouble("Could not load starred moments. " + message(e)); });
    return () => { active = false; };
  }, [linked, starring, pass]);
  useEffect(() => {
    if (!seek || !snapshot) return;
    const part = parts.find(item => item.lines.some(line => line.start === seek));
    if (part) { setTalk(part.key); setSeek(0); }
  }, [seek, snapshot, parts]);
  const left = useMemo(() => onlyHere(clips, snapshot?.lines ?? [], waiting), [clips, snapshot, waiting]);
  const stars = snapshot?.stars ?? [];
  const show = (next: Tab) => {
    Keyboard.dismiss();
    setTab(next); select(undefined); setDay(""); setTalk(""); setQuery(""); setLimit(50); setSearching(false);
    setStarring(false); setStarredOnly(false);
    if (next === "Lifelog") setChosen(undefined);
  };
  const body = [ui.copy, { color: c.ink }];
  const small = [ui.small, { color: c.muted }];
  const heading = [ui.heading, { color: c.ink }];
  const input = [ui.input, { backgroundColor: c.panel, borderColor: c.line, color: c.ink }];
  const rule = { borderBottomWidth: 1, borderBottomColor: c.line, paddingBottom: 16 };
  const field = (placeholder: string, send?: () => void) =>
    <TextInput value={query} onChangeText={q => { setQuery(q); setLimit(50); }} autoFocus={tab === "Lifelog"}
      placeholder={placeholder} accessibilityLabel={placeholder} placeholderTextColor={c.muted} style={input}
      returnKeyType={send ? "send" : "search"} clearButtonMode="while-editing" onSubmitEditing={send} />;
  const speechOn = saved.speech && installed();
  const downloading = speech === "Downloading Whisper Tiny…";
  const toggleSpeech = async () => {
    if (speechOn) return change({ ...saved, speech: false });
    setSpeech("Downloading Whisper Tiny…");
    try { if (!installed()) await install(); change({ ...saved, speech: true }); again(); }
    finally { setSpeech(""); }
  };
  const speechControl = <Pressable accessibilityRole="button" onPress={() => toggleSpeech().catch(failed)}
    disabled={downloading} style={[ui.row, { minHeight: 44 }]}>
    <Feather name={speechOn ? "pause-circle" : installed() ? "play-circle" : "download"} size={18} color={c.accent} />
    <Text style={[ui.label, {color: c.accent, flexShrink: 1}]}>
      {downloading ? speech : speechOn ? "Pause transcription" : installed() ? "Resume transcription" : "Enable offline transcription · 78 MB"}
    </Text>
  </Pressable>;
  const erase = () => selected && Alert.alert("Delete this recording?",
    "Audio and transcript will be removed from this phone, skipped on future downloads and may be cleared from the pendant. This may be your only copy. Computer copies and uploads already in progress are unaffected.", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => {
        local!.library.erase(selected.id).then(() => { select(undefined); redraw(); }).catch(failed);
      } },
    ]);
  const share = () => selected && Alert.alert("Share this recording", undefined, [
    { text: "Audio", onPress: () => { shareAudio(selected).catch(failed); } },
    ...(selected.transcript ? [{ text: "Transcript", onPress: () => { shareText(selected).catch(failed); } }] : []),
    { text: "Cancel", style: "cancel" as const },
  ]);
  const saveTitle = async () => {
    if (!selected || !local) return;
    await local.library.rename(selected.id, title);
    select({ ...selected, title: title.trim() });
    setEditing(false); redraw();
  };
  const add = () => {
    if (local && query.trim()) local.library.add(query).then(() => { setQuery(""); redraw(); Keyboard.dismiss(); }).catch(failed);
  };
  const ask = async () => {
    if (!linked || !query.trim() || asking) return;
    Keyboard.dismiss(); setAsking(true); setAnswer(undefined);
    try { setAnswer(await linked.ask(query.trim())); } catch (e) { failed(e); } finally { setAsking(false); }
  };
  const reminder = (id: number, text: string, done: boolean, toggle: () => Promise<void>, remove?: () => void, source?: string) =>
    <View key={id} style={[ui.row, rule]}>
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: done }} onPress={() => toggle().catch(failed)}
        style={[ui.row, {flex: 1, minHeight: 44, gap: 14}]}>
        <Feather name={done ? "check-circle" : "circle"} size={23} color={done ? c.accent : c.muted} />
        <View style={{flex: 1}}>
          {!!source && <Text style={small}>{source}</Text>}
          <Text style={[ui.voice, {color: done ? c.muted : c.ink, fontSize: 21, lineHeight: 27, textDecorationLine: done ? "line-through" : "none"}]}>{text}</Text>
        </View>
      </Pressable>
      {done && remove && <IconButton icon="trash-2" size={17} label="Remove reminder" color={c.muted} onPress={remove} />}
    </View>;
  const star = <Feather name="star" size={13} color={gold} accessibilityLabel="Starred" />;
  const spoken = (line: Line, i: number) => <View key={i} style={[{gap: 5}, line.marked && {borderLeftWidth: 3, borderLeftColor: gold, paddingLeft: 12}]}>
    <Text style={small}>{!!line.stars?.length && <>{star} </>}{clock(line.start)}  {line.speaker?.name}</Text>
    <Text selectable style={[ui.voice, {color: c.ink, fontSize: 20, lineHeight: 28}]}>{line.text}</Text>
  </View>;
  const renameField = (on: string, id: number) => <TextInput style={input} placeholder="Rename and press Return"
    placeholderTextColor={c.muted} returnKeyType="done" onSubmitEditing={e => {
      const name = e.nativeEvent.text.trim();
      if (name && linked) linked.rename(on, id, name).then(again).catch(failed);
    }} />;
  const nameOf = (part: Group) => part.title || part.lines[0].text.slice(0, 70);
  const play = (clip: Clip) => { Keyboard.dismiss(); setEditing(false); setAutoplay(true); select(clip); };
  const row = (part: Group) => <Pressable key={part.key} accessibilityRole="button" style={[rule, {gap: 6}]}
    onPress={() => { Keyboard.dismiss(); setTalk(part.key); }}>
    <Text style={[ui.small, {color: c.accent, fontFamily: "Medium"}]}>{starsOf(part, stars).length > 0 && <>{star} </>}{clock(part.start)}
      <Text style={{color: c.muted, fontFamily: "Outfit"}}>   ·   {part.lines.length} {part.lines.length === 1 ? "line" : "lines"}{part.kind === "podcast" ? "   ·   Podcast" : ""}</Text>
    </Text>
    <Text style={heading} numberOfLines={2}>{nameOf(part)}</Text>
    {!!part.event && <Text style={small}>{part.event}</Text>}
    {!!part.summary.length && <Text style={[ui.copy, {color: c.muted}]} numberOfLines={3}>{part.summary.join(" ")}</Text>}
  </Pressable>;
  const jump = (hit: Hit) => {
    Keyboard.dismiss(); setSearching(false); setQuery("");
    choose(new Date(hit.day + "T00:00:00").getTime()); setSeek(hit.start);
  };
  // A star with no words in any conversation still has its place in the day.
  const moment = (item: Star, when: string, open?: () => void) => <Pressable key={"s" + item.id} style={[rule, {gap: 5}]}
    accessibilityRole={open ? "button" : undefined} disabled={!open} onPress={open}>
    <Text style={[ui.small, {color: c.accent}]}>{star} {when}{item.title ? "   ·   " + item.title : ""}</Text>
    {item.lines.map((line, i) => <Text key={i} numberOfLines={3} style={line.id === item.line ? body : [ui.copy, {color: c.muted}]}>
      {line.speaker ? line.speaker.name + ": " : ""}{line.text}
    </Text>)}
    {!item.lines.length && <Text style={small}>No words around it. They may still be on the way.</Text>}
  </Pressable>;
  const openStar = (item: Star) => {
    const line = starredLine(item);
    setStarring(false);
    choose(new Date((line ? dayKey(line.start) : item.day) + "T00:00:00").getTime());
    if (line) setSeek(line.start);
  };
  const openLine = (id: number) => {
    const part = parts.find(item => item.lines.some(line => line.id === id));
    if (part) setTalk(part.key);
  };
  const loose = stars.filter(item => !parts.some(part => starsOf(part, [item]).length));
  const listed = starredOnly ? parts.filter(part => starsOf(part, stars).length) : fold(parts, stars);
  const timeline = [
    ...listed.map(item => ({ at: Array.isArray(item) ? item[0].start : item.start, item })),
    ...loose.map(item => ({ at: item.ts, item })),
  ].sort((a, b) => a.at - b.at).map(({ item }) => !Array.isArray(item) && "ts" in item ? moment(item, clock(item.ts)) :
    !Array.isArray(item) ? row(item) : unfolded === item[0].key ? item.map(row) :
      <Pressable key={item[0].key} accessibilityRole="button" style={[rule, {gap: 4}]} onPress={() => setUnfolded(item[0].key)}>
        <Text style={[ui.small, {color: c.accent}]}>{clock(item[0].start)}   ·   {item.length} short {item.length === 1 ? "moment" : "moments"}</Text>
        <Text style={small} numberOfLines={1}>{item.flatMap(part => part.lines.map(line => line.text)).join(" · ")}</Text>
      </Pressable>);
  const results = found?.q === sought ? found : undefined;
  const above = !linked || tab !== "Lifelog" ? undefined : sought ? <View style={{gap: 16, paddingBottom: 26}}>
    {!results && <Text style={small}>Searching…</Text>}
    {results?.saved && <Text style={small}>Your computer is out of reach, so only saved days were searched.</Text>}
    {results && !results.hits.length && !clips.length && <Text style={small}>No matches.</Text>}
    {results?.hits.slice(0, 50).map((hit, i) => <Pressable key={i} accessibilityRole="button" style={[rule, {gap: 5}]}
      onPress={() => jump(hit)}>
      <Text style={[ui.small, {color: c.accent}]}>{displayDay(hit.start)}   ·   {clock(hit.start)}  {hit.speaker?.name}</Text>
      <Text style={body} numberOfLines={3}>{hit.text}</Text>
    </Pressable>)}
    {!!clips.length && <Text style={[ui.eyebrow, {color: c.accent}]}>On this phone</Text>}
  </View> : !wanted ? undefined : <View style={{gap: 20, paddingBottom: 26}}>
    {!!snapshot?.recap && <View style={[rule, {gap: 8}]}>
      <Text style={heading}>{snapshot.recap.headline}</Text>
      {!!snapshot.recap.starred?.length && <>
        <Text style={[ui.eyebrow, {color: c.accent}]}>Starred moments</Text>
        {snapshot.recap.starred.map((item, i) => <Pressable key={i} disabled={!item.line_id} onPress={() => openLine(item.line_id!)}
          accessibilityRole={item.line_id ? "button" : undefined}>
          <Text style={body}>{star} <Text style={{color: c.accent}}>{item.time}</Text>
            {item.kind === "todo" ? "  To do" : item.kind === "important" ? "  Important" : ""}  {item.gist}</Text>
        </Pressable>)}
      </>}
      {snapshot.recap.points.map((point, i) => <Text key={i} style={body}>•  {point}</Text>)}
    </View>}
    {!snapshot && <Text style={small}>{unread || "Loading…"}</Text>}
    {snapshot && !parts.length && !stars.length && <Text style={small}>{notice ? "Nothing saved for this day." : "Your computer has nothing for this day."}</Text>}
    {(stars.length > 0 || starredOnly) && <Button quiet colours={c} icon="star" onPress={() => setStarredOnly(!starredOnly)}
      label={starredOnly ? "Show everything" : "Starred only (" + stars.length + ")"} />}
    {starredOnly && !timeline.length && <Text style={small}>No starred moments on this day.</Text>}
    {timeline}
    {!starredOnly && left.length > 0 && <Text style={[ui.eyebrow, {color: c.accent}]}>
      {left.every(clip => waiting.has(clip.id)) ? "Only on this phone" : "Other recordings on this phone"}
    </Text>}
  </View>;
  const busy = status && ["syncing", "looking", "connecting"].includes(status.pendant);
  const paused = !busy && status?.pausedMs != null;
  const connected = !paused && status?.pendant === "idle" && !!status.lastSyncMs;
  const backup = linked && status ? computerLine(status) : null;
  const detail = !!selected || !!opened || !!day || starring;
  const caption = saved.demo ? "Sample recordings" : status ? pendantLine(status, Date.now()) : "Starting";
  const device = <Pressable accessibilityRole="button" accessibilityLabel="Pendant" accessibilityHint={caption}
    onPress={settings} style={[ui.row, { minHeight: 44 }]}>
    <View style={[ui.row, {backgroundColor: "#253a30", borderRadius: 22, paddingHorizontal: 13, height: 36, gap: 7}]}>
      <Feather name={busy ? "refresh-cw" : paused ? "pause" : "radio"} size={16} color={connected ? "#7ce3bb" : gold} />
      <Text style={{fontFamily: "Medium", fontSize: 14, color: paper}}>
        {busy ? status?.pendant === "looking" ? "Looking…" : status?.pendant === "connecting" ? "Connecting…" : "Syncing…" :
          saved.demo ? "Samples" : paused ? "Paused" : connected ? status?.battery != null ? status.battery + "%" : "Synced" : status ? "Offline" : "Pendant"}
      </Text>
      <Feather name="chevron-right" size={14} color={pale} />
    </View>
  </Pressable>;
  const top = <View style={[ui.screen, { backgroundColor: forest, paddingTop: 7, paddingBottom: detail ? 8 : 19, gap: 0 }]}>
    <View style={ui.between}>
      {detail ? <Pressable accessibilityRole="button" accessibilityLabel={"Back to " + tab} style={[ui.row, { minHeight: 44 }]}
        onPress={() => {
          // A recording played from a conversation goes back to that conversation.
          if (selected) select(undefined); else if (talk || day) { setTalk(""); setDay(""); } else setStarring(false);
          setEditing(false);
        }}>
        <Feather name="arrow-left" size={20} color={gold} /><Text style={[ui.label, {color: paper}]}>{tab}</Text>
      </Pressable> : <Brand />}
      {device}
    </View>
    {!detail && (tab !== "Lifelog" ? <Text style={[ui.title, { color: paper, marginTop: 17 }]}>{tab}</Text> :
      searching ? <View style={[ui.row, {marginTop: 14}]}>
        <View style={{flex: 1}}>{field("Search all recordings")}</View>
        <IconButton label="Close search" icon="x" color={paper} onPress={() => { setSearching(false); setQuery(""); }} />
      </View> : <Calendar c={c} dates={dates} current={current} choose={choose} search={() => setSearching(true)}
        starred={linked ? () => { setStarList(undefined); setStarring(true); } : undefined} />)}
  </View>;
  const nav = <SafeAreaView edges={["bottom"]} style={{backgroundColor: c.panel, borderTopColor: c.line, borderTopWidth: 1}}>
    <View style={[ui.between, { gap: 0, paddingVertical: 8 }]}>
      {([...tabs, "Pendant"] as const).map(t => {
        const selected = t === tab;
        const color = selected ? c.accent : c.muted;
        return <Pressable key={t} accessibilityRole={t === "Pendant" ? "button" : "tab"} accessibilityState={{ selected }}
          accessibilityLabel={t === "Pendant" ? "Settings" : t}
          style={[ui.center, {flex: 1, gap: 4, minHeight: 51}]} onPress={() => t === "Pendant" ? settings() : show(t)}>
          <Feather name={t === "Pendant" ? "sliders" : icons[t]} color={color} size={21} />
          <Text numberOfLines={1} adjustsFontSizeToFit style={{fontFamily: selected ? "Semi" : "Medium", fontSize: 12, color}}>
            {t === "Pendant" ? "Settings" : t}
          </Text>
        </Pressable>;
      })}
    </View>
  </SafeAreaView>;
  return <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} keyboardVerticalOffset={insets.top} behavior="padding">
    <View style={{ backgroundColor: forest }}>{top}</View>
    {!!backup && !detail && <Pressable onPress={settings} style={{padding: 10, backgroundColor: c.wash}}>
      <Text style={[...small, { textAlign: "center" }]}>{backup}</Text>
    </Pressable>}
    {notice && (linked || tab !== "Lifelog") && !detail ? <Text style={[...small, {padding: 12}]}>{notice}</Text> : null}
    {selected ? <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingBottom: 40}}>
      <View style={{backgroundColor: forest, borderBottomLeftRadius: 25, borderBottomRightRadius: 25}}>
        <View style={[ui.screen, { paddingTop: 14, paddingBottom: 26 }]}>
          <Text style={[ui.small, {color: pale}]}>{displayDay(selected.start)}   ·   {clock(selected.start)}</Text>
          {editing ? <View style={ui.row}>
            <TextInput style={[...input, {flex: 1}]} placeholder="Recording name" maxLength={160} accessibilityLabel="Recording name"
              placeholderTextColor={c.muted} value={title} onChangeText={setTitle} autoFocus returnKeyType="done" onSubmitEditing={() => saveTitle().catch(failed)} />
            <IconButton label="Save name" icon="check" color={forest} fill={gold} onPress={() => saveTitle().catch(failed)} />
          </View> : <Pressable accessibilityRole="button" accessibilityLabel="Rename recording" style={ui.between}
            onPress={() => {setTitle(selected.title); setEditing(true);}}>
            <Text style={[ui.title, {color: paper, flex: 1}]}>{selected.title || "Recording at " + clock(selected.start)}</Text>
            <Feather name="edit-2" color={pale} size={18} />
          </Pressable>}
          <Player key={selected.id} clip={selected} autoplay={autoplay} />
        </View>
      </View>
      <View style={ui.screen}>
        <View style={ui.between}>
          <Text style={[ui.eyebrow, {color: c.accent}]}>Transcript</Text>
          <View style={ui.row}>
            <IconButton icon="share" color={c.muted} label="Share recording" size={18} onPress={share} />
            <IconButton icon="trash-2" color={c.muted} label="Delete recording from phone" size={18} onPress={erase} />
          </View>
        </View>
        <Text selectable style={[ui.voice, {color: c.ink, fontSize: 22, lineHeight: 32}]}>
          {selected.transcript === null ? speechOn ? "Waiting for transcription." : "Enable transcription to read this recording." : selected.transcript || "No speech detected."}
        </Text>
        {!!speech && !downloading && <Text style={small}>{speech}</Text>}
        {speechControl}
      </View>
    </ScrollView> : opened && tab === "Lifelog" ? <ScrollView contentContainerStyle={ui.screen} keyboardShouldPersistTaps="handled">
      <Text style={small}>{displayDay(opened.start)}   ·   {clock(opened.start)}</Text>
      <Text style={heading}>{nameOf(opened)}</Text>
      {!!opened.summary.length && <Text style={body}>{opened.summary.join("\n")}</Text>}
      {clips.filter(clip => overlaps(clip, opened)).sort((a, b) => a.start - b.start).map(clip =>
        <Button key={clip.id} quiet colours={c} icon="play" label={"Play this phone's audio from " + clock(clip.start)}
          onPress={() => play(clip)} />)}
      {starsOf(opened, stars).filter(item => !item.line).map(item =>
        <Text key={item.id} style={small}>{star} Starred at {clock(item.ts)}</Text>)}
      {opened.lines.map(spoken)}
      {!!opened.id && renameField(wanted, opened.id)}
    </ScrollView> : starring && tab === "Lifelog" ? <ScrollView contentContainerStyle={ui.screen}>
      <Text style={heading}>Starred</Text>
      {!starList && <Text style={small}>{starTrouble || "Loading…"}</Text>}
      {starList?.saved && <Text style={small}>Your computer is out of reach, so only saved days are listed.</Text>}
      {starList && !starList.stars.length && <Text style={small}>Nothing is starred yet. Press the pendant's button once to mark a moment; it appears here after the next sync.</Text>}
      {starList?.stars.length === STARS_SHOWN && <Text style={small}>The newest {STARS_SHOWN} are listed.</Text>}
      {starList?.stars.map(item => moment(item, displayDay(item.ts) + "   ·   " + clock(item.ts), () => openStar(item)))}
    </ScrollView> : tab === "Lifelog" ? <>
      {!!speech && !downloading && <Text style={[...small, {paddingHorizontal: 22, paddingTop: 8}]}>{speech}</Text>}
      <Timeline c={c} clips={above && !sought ? starredOnly ? [] : left : clips} header={above}
        dates={dates} current={current} query={query.trim()} ready={loaded}
        settings={settings} latest={() => setChosen(undefined)}
        open={(item, play) => { Keyboard.dismiss(); setEditing(false); setAutoplay(play); select(item); }}
        more={(!above || !!sought) && clips.length === limit ? () => setLimit(limit + 50) : undefined} />
      {!speechOn && !searching && <View style={[ui.center, {paddingVertical: 5}]}>{speechControl}</View>}
    </> : <ScrollView contentContainerStyle={ui.screen} keyboardShouldPersistTaps="handled">
      {tab === "Reminders" ? <>
        <View style={ui.row}>
          <View style={{flex: 1}}>{field("New reminder on this phone", add)}</View>
          <IconButton label="Add reminder" icon="plus" color={forest} fill={gold} onPress={add} disabled={!local || !query.trim()} />
        </View>
        {!tasks.length && !reminders.length && <View style={[ui.center, {gap: 12, paddingTop: 40}]}>
          <Signal compact /><Text style={heading}>Nothing on your list</Text>
          <Text style={small}>Add a reminder above to keep it on this phone.</Text>
        </View>}
        {tasks.map(item => reminder(item.id, item.text, !!item.done, async () => { await local!.library.toggle(item.id); redraw(); },
          () => local!.library.remove(item.id).then(redraw).catch(failed)))}
        {!!reminders.length && <Text style={[ui.eyebrow, {color: c.accent}]}>From your computer</Text>}
        {linked && reminders.map(item => reminder(item.id, item.text, item.status === "done",
          async () => { await linked.toggle(item); redraw(); again(); }, undefined, item.from))}
      </> : tab === "Ask" && linked ? <>
        {!answer && <Signal compact />}
        <Text style={heading}>What would you like to remember?</Text>
        {field("Ask about your conversations", ask)}
        <Button icon="arrow-up-right" colours={c} onPress={ask} disabled={!query.trim() || asking} label={asking ? "Asking…" : "Ask your Lifelog"} />
        <Text style={small}>Ask uses the model and recordings on your computer.</Text>
        {answer && <>
          <Text selectable style={[ui.voice, {color: c.ink, fontSize: 21, lineHeight: 30}]}>{answer.answer}</Text>
          {Object.entries(answer.lines ?? {}).map(([id, line]) => <Text key={id} style={small}>[{id}] {line.text}</Text>)}
        </>}
      </> : day && linked ? <>
        <Text style={heading}>{displayDay(new Date(day + "T12:00:00").getTime())}</Text>
        {!snapshot && <Text style={small}>{unread || "Loading…"}</Text>}
        {snapshot?.talks.map(t => <View key={t.id} style={[rule, {gap: 12}]}>
          <Text style={heading}>{t.title}</Text>
          <Text style={body}>{t.summary.join("\n")}</Text>
          {renameField(wanted, t.id)}
        </View>)}
        {snapshot?.lines.map(spoken)}
      </> : <>
        {field("Search your computer archive")}
        <Text style={small}>Opening a day saves it for offline reading. Search covers saved days and headlines. Find synced audio in Lifelog.</Text>
        <Button label="Open web client" icon="external-link" colours={c} quiet onPress={web} />
        {days.map(item => <Pressable key={item.day} style={[ui.between, rule, { minHeight: 48 }]} accessibilityRole="button"
          onPress={() => { Keyboard.dismiss(); setDay(item.day); }}>
          <Text style={[ui.voice, {fontSize: 21, color: c.ink, flexShrink: 1}]}>{displayDay(new Date(item.day + "T12:00:00").getTime())}</Text>
          <Feather name="chevron-right" size={19} color={c.accent} />
        </Pressable>)}
        {!days.length && <Text style={small}>{query.trim() ? "No matching days." : "No days yet."}</Text>}
      </>}
    </ScrollView>}
    {!detail && !searching && nav}
  </KeyboardAvoidingView>;
}
