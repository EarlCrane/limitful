import Constants from "expo-constants";
import { type ReactNode, useEffect, useState } from "react";
import { Alert, Linking, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Feather from "@expo/vector-icons/Feather";
import { supported as staysOpen } from "../modules/background-sync";
import { Button, Card, type Colours, forest, IconButton, type IconName, paper, Row, Top, ui } from "./brand";
import { clock, dayName } from "./dates";
import type { FreeWhen, Status } from "./engine";
import type { Month } from "./library";
import type { Note } from "./queue";
import { recent, syncNow } from "./service";
import type { Saved, Theme } from "./settings";
import { exportMonth } from "./share";
import { failed, type Library } from "./useLibrary";
import { computerWords, megabytes, monthName, storedWords } from "./words";

const REPO = "https://github.com/andreibondarev/limitful";
const visit = (url: string) => { Linking.openURL(url).catch(failed); };

type Choice<T> = readonly [value: T, icon: IconName, title: string, about: string, more?: string];
/** One of a few, each with what it means. */
export function Choices<T extends string>({ value, choose, options, colours: c }: { value: T | null; choose(value: T): void; options: Choice<T>[]; colours: Colours }) {
  return <View accessibilityRole="radiogroup" style={{ gap: 12 }}>
    {options.map(([mine, icon, title, about, more]) => {
      const on = value === mine;
      return <Pressable key={mine} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={`${title}. ${about}${more ? " " + more : ""}`} onPress={() => choose(mine)}
        style={{ flexDirection: "row", alignItems: "flex-start", gap: 14, paddingHorizontal: 16, paddingVertical: 18, borderWidth: 2, borderRadius: 22, borderColor: on ? c.accent : c.line, backgroundColor: c.panel }}>
        <View style={[ui.center, { width: 44, height: 44, borderRadius: 22, backgroundColor: c.wash }]}><Feather name={icon} size={20} color={c.accent} /></View>
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={[ui.label, { fontFamily: "Semi", color: c.ink }]}>{title}</Text>
          <Text style={[ui.small, { color: c.muted }]}>{about}</Text>
          {!!more && <Text style={[ui.tiny, { fontFamily: "Medium", color: c.accent }]}>{more}</Text>}
        </View>
        <View style={[ui.center, { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: on ? c.accent : c.box, backgroundColor: on ? c.accent : "transparent" }]}>
          {on && <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.bg }} />}
        </View>
      </Pressable>;
    })}
  </View>;
}

/** The two answers to when the pendant may clear a recording. */
export function Clears({ value, choose, colours }: { value: FreeWhen | null; choose(value: FreeWhen): void; colours: Colours }) {
  return <Choices value={value} choose={choose} colours={colours} options={[
    ["phone", "smartphone", "Phone only", "The pendant clears its copy once this phone has it. If you lose the phone, you lose the recordings.", "All you need is this phone."],
    ["computer", "monitor", "Phone and web app", "The pendant holds its copy until your computer has one too. Until you link one, nothing is cleared and the pendant can fill up.", "Safest, if you run the web app."],
  ]} />;
}

export function Page({ title, about, colours: c, back, children }: { title: string; about?: string; colours: Colours; back(): void; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: c.bg }}>
    <Top back={back} colours={c} />
    <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={[ui.page, { gap: 18, paddingHorizontal: 20, paddingTop: 6, paddingBottom: insets.bottom + 20 }]}>
      <Text accessibilityRole="header" style={[ui.title, { fontSize: 29, lineHeight: 36, color: c.ink }]}>{title}</Text>
      {!!about && <Text style={[ui.copy, { color: c.muted }]}>{about}</Text>}
      {children}
    </ScrollView>
  </View>;
}

export function ClearsPage({ saved, change, colours, back }: { saved: Saved; change(next: Saved): void; colours: Colours; back(): void }) {
  return <Page title="When the pendant clears audio" about="It clears a recording once it is safely saved. Choose what counts as safe." colours={colours} back={back}>
    <Clears value={saved.freeWhen} colours={colours} choose={(freeWhen) => { if (freeWhen !== saved.freeWhen) change({ ...saved, freeWhen }); }} />
    {saved.freeWhen === "computer" && !saved.token && <Text style={[ui.small, { color: colours.muted }]}>
      The web app isn’t linked, so nothing is cleared yet. The pendant can fill up.
    </Text>}
  </Page>;
}

export function ExportPage({ library, colours: c, back }: { library: Library; colours: Colours; back(): void }) {
  const [months, setMonths] = useState<Month[]>();
  const [busy, setBusy] = useState<{ month: string; done: number } | null>(null);
  useEffect(() => { library.local?.library.months().then(setMonths).catch(failed); }, [library.local]);
  const save = async (month: Month) => {
    setBusy({ month: month.month, done: 0 });
    try {
      const problems = await exportMonth(month, (done) => { if (done % 10 === 0) setBusy({ month: month.month, done }); });
      if (problems) Alert.alert("Export", `${problems} recording${problems === 1 ? "" : "s"} had no readable audio. They are listed in the file.`);
    } catch (error) {
      failed(error);
    } finally {
      setBusy(null);
    }
  };
  return <Page title="Export" colours={c} back={back}
    about={months && !months.length ? "Nothing to export yet." : "A zip file for each month, with the audio, transcripts and reminders. Save it somewhere other than this phone."}>
    {!!months?.length && <Card colours={c}>
      {months.map((month, i) => <Row key={month.month} icon="archive" title={monthName(month.month)} colours={c} last={i === months.length - 1} disabled={!!busy} onPress={() => { save(month); }}
        detail={busy?.month === month.month ? `Preparing ${busy.done} of ${month.total}` : `${month.total} recording${month.total === 1 ? "" : "s"}, ${megabytes(month.bytes)}`} />)}
    </Card>}
  </Page>;
}

export function HistoryPage({ colours: c, now, back }: { colours: Colours; now: number; back(): void }) {
  const [notes, setNotes] = useState<Note[]>([]);
  useEffect(() => { recent(60).then(setNotes).catch(() => {}); }, [now]);
  return <Page title="Sync history" about={notes.length ? "What the app did, newest first, on screen and off." : "Nothing yet."} colours={c} back={back}>
    {notes.map((note, i) => <View key={i} style={{ gap: 2 }}>
      <Text style={[ui.tiny, { color: c.muted }]}>{dayName(note.atMs, now)}, {clock(note.atMs)}</Text>
      <Text style={[ui.small, { color: c.ink }]}>{note.what}</Text>
    </View>)}
  </Page>;
}

const THEMES = [["system", "smartphone", "System"], ["light", "sun", "Light"], ["dark", "moon", "Dark"]] as const satisfies [Theme, IconName, string][];

/** Light, dark, or whatever the phone is set to. */
function Themes({ value, choose, colours: c }: { value: Theme; choose(value: Theme): void; colours: Colours }) {
  return <View accessibilityRole="radiogroup" accessibilityLabel="Theme" style={{ flexDirection: "row", gap: 4, padding: 6 }}>
    {THEMES.map(([mine, icon, name]) => {
      const on = mine === value;
      return <Pressable key={mine} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={name} accessibilityHint={mine === "system" ? "Follows your phone" : undefined} onPress={() => choose(mine)}
        style={({ pressed }) => [ui.center, { flex: 1, minHeight: 64, gap: 5, paddingHorizontal: 4, paddingVertical: 10, borderRadius: 14, backgroundColor: on ? c.wash : "transparent", opacity: pressed ? 0.6 : 1 }]}>
        <Feather name={icon} size={20} color={on ? c.accent : c.muted} />
        <Text style={[ui.section, { fontFamily: on ? "Semi" : "Medium", color: on ? c.accent : c.muted, textAlign: "center" }]}>{name}</Text>
      </Pressable>;
    })}
  </View>;
}

export function Settings({ saved, change, status, library, colours: c, close, go, erase, leave }: {
  saved: Saved; change(next: Saved): void; status: Status | null; library: Library; colours: Colours;
  close(): void; go(page: "erase" | "clears" | "export" | "history" | "web" | "speech" | "claude"): void; erase(): Promise<void>; leave(): Promise<void>;
}) {
  const insets = useSafeAreaInsets();
  const { speech } = library, stored = storedWords(status);
  // The engine reads these as it goes; a sync makes it notice.
  const set = (next: Partial<Saved>) => { change({ ...saved, ...next }); setTimeout(syncNow, 500); };
  const ask = () => Alert.alert("Erase everything on this phone?",
    "Recordings, transcripts, summaries, reminders, settings and keys will be removed. This may be your only copy, and it cannot be undone. Copies on the pendant or a computer stay there.", [
      { text: "Cancel", style: "cancel" },
      { text: "Erase everything", style: "destructive", onPress: () => { erase().catch(failed); } },
    ]);
  return <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: c.bg }}>
    <View style={[ui.between, ui.page, { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 14 }]}>
      <Text accessibilityRole="header" style={[ui.title, { color: c.ink }]}>Settings</Text>
      <IconButton icon="x" label="Close settings" color={c.ink} fill={c.wash} onPress={close} />
    </View>
    <ScrollView contentContainerStyle={[ui.page, { gap: 17, paddingHorizontal: 20, paddingBottom: insets.bottom + 20 }]}>
      {saved.demo ? <View style={{ gap: 16, padding: 20, borderRadius: 20, backgroundColor: forest }}>
        <Text style={[ui.copy, { color: paper }]}>These recordings are samples: a made-up conversation, read by synthetic voices.</Text>
        <Button look="gold" label="Set up my pendant" icon="bluetooth" colours={c} onPress={() => { leave().catch(failed); }} />
      </View> : <Card title="Pendant" colours={c}>
        <Row icon="zap" title="Sync as you talk" detail="May use more battery" on={saved.live} change={(live) => set({ live })} colours={c} />
        <Row icon="bell" title="Tell me when syncing stops" on={saved.alerts} change={(alerts) => change({ ...saved, alerts })} colours={c} />
        {staysOpen && <Row icon="refresh-cw" title="Sync in the background" detail="Shows a notification while it’s on" on={saved.background} change={(background) => set({ background })} colours={c} />}
        <Row icon="hard-drive" title="When the pendant clears audio" detail={saved.freeWhen === "phone" ? "After this phone has it" : "After the web app has it"} onPress={() => go("clears")} colours={c} />
        <Row icon="list" title="Sync history" onPress={() => go("history")} colours={c} />
        <Row icon="trash-2" title="Erase the pendant" detail={stored === "Empty" ? "Nothing on it" : stored ? `${stored} on it` : undefined} onPress={() => go("erase")} colours={c} bad last />
      </Card>}
      <Card title="Your recordings" colours={c}>
        {!saved.demo && <Row icon="monitor" title="Web app" detail={computerWords(status, !!saved.token)} onPress={() => go("web")} colours={c} />}
        {!saved.demo && <Row icon="type" title="Speech into text" onPress={() => go("speech")} colours={c}
          detail={speech.state === "downloading" ? `Downloading, ${speech.size}` : speech.problem ?? (!speech.on ? "Off" : speech.here ? "On this phone" : "By Deepgram")} />}
        {!saved.demo && <Row icon="align-left" title="Summaries and answers" onPress={() => go("claude")} colours={c}
          detail={library.claudeProblem ?? (saved.claudeKey ? "By Claude, with your key" : saved.token ? "From your computer" : "Off")} />}
        <Row icon="archive" title="Export" detail="A zip file for each month" onPress={() => go("export")} colours={c} />
        <Row icon="trash-2" title="Erase this phone" onPress={ask} colours={c} last />
      </Card>
      <Card title="Theme" colours={c}>
        <Themes value={saved.theme} colours={c} choose={(theme) => { if (theme !== saved.theme) change({ ...saved, theme }); }} />
      </Card>
      <Card title="Limitful" colours={c}>
        <Row link icon="help-circle" title="Guide" onPress={() => visit(REPO + "/blob/main/docs/guide.md#the-phone-app")} colours={c} />
        <Row link icon="message-square" title="Report a problem" onPress={() => visit(REPO + "/issues/new/choose")} colours={c} />
        <Row link icon="code" title="Source code and licences" onPress={() => visit(REPO)} colours={c} />
        <Row link icon="shield" title="Privacy" onPress={() => visit("https://limitful.ai/privacy.html")} colours={c} last />
      </Card>
      <Text style={[ui.tiny, { color: c.muted, textAlign: "center" }]}>
        Version {Constants.expoConfig?.version}. Free and open source, MIT licence. Not affiliated with or endorsed by Limitless or Meta.
      </Text>
    </ScrollView>
  </View>;
}
