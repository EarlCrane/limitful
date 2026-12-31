/** The app once it is set up: four tabs with the pendant's bar above them, and the pages that open over them. */

import Feather from "@expo/vector-icons/Feather";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { AppState, BackHandler, Keyboard, KeyboardAvoidingView, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type Colours, dark, forest, type IconName, Over, ui } from "./brand";
import { Ask, Chats } from "./Asking";
import { Conversation } from "./Conversation";
import { midnight } from "./dates";
import { Dock } from "./Dock";
import type { Status } from "./engine";
import { Erased, ErasePage } from "./Erase";
import { ClaudePage, SpeechPage } from "./Keys";
import { Lifelog } from "./Lifelog";
import { Pendant } from "./Pendant";
import { usePlayback } from "./playback";
import { Reminders } from "./Reminders";
import { Search } from "./Search";
import { client, type Offer } from "./server";
import { cancelPause, setPaused, subscribe, syncNow } from "./service";
import type { Saved } from "./settings";
import { ClearsPage, ExportPage, HistoryPage, Settings } from "./Preferences";
import { failed, useLibrary } from "./useLibrary";
import { Browser, LinkUp, WebApp } from "./WebApp";
import { type Dock as State, dock } from "./words";

const TABS = [["Lifelog", "book-open"], ["Search", "search"], ["Ask", "message-circle"], ["Reminders", "check-circle"]] as const satisfies [string, IconName][];
type Tab = (typeof TABS)[number][0];
type Page = { kind: "pendant" | "settings" | "erase" | "erased" | "clears" | "export" | "history" | "web" | "browser" | "link" | "speech" | "claude" | "chats" } | { kind: "talk"; at: number };

export function Home({ saved, change, colours: c, leave, erase, offer, answered }: {
  saved: Saved; change(next: Saved): void; colours: Colours; leave(): Promise<void>; erase(): Promise<void>; offer: Offer | null; answered(): void;
}) {
  const insets = useSafeAreaInsets();
  const [status, setStatus] = useState<Status | null>(null);
  const [now, setNow] = useState(Date.now());
  const [tab, setTab] = useState<Tab>("Lifelog");
  const [chat, setChat] = useState<number | null>(null);
  const [handed, setHanded] = useState<{ question: string } | null>(null);
  const [pages, setPages] = useState<Page[]>([]);
  const [connecting, setConnecting] = useState(false);
  const [typing, setTyping] = useState(false);
  const [kept, setKept] = useState(0);
  const library = useLibrary(saved, change, status);
  const playback = usePlayback();

  useEffect(() => subscribe((next) => { setStatus(next); setNow(Date.now()); }), []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 20_000);
    const sub = AppState.addEventListener("change", () => setNow(Date.now()));
    const shown = Keyboard.addListener("keyboardDidShow", () => setTyping(true)), hidden = Keyboard.addListener("keyboardDidHide", () => setTyping(false));
    return () => { clearInterval(timer); for (const each of [sub, shown, hidden]) each.remove(); };
  }, []);
  const today = midnight(now);
  useEffect(() => { setKept(library.days?.find((day) => day.day === today)?.length ?? 0); }, [library.days, today]);

  const open = (page: Page) => { Keyboard.dismiss(); setPages((was) => [...was, page]); };
  const back = () => { Keyboard.dismiss(); setPages((was) => was.slice(0, -1)); };
  const talk = (at: number) => open({ kind: "talk", at });
  useEffect(() => { if (offer && !saved.demo) setPages((was) => was.at(-1)?.kind === "link" ? was : [...was, { kind: "link" }]); }, [offer, saved.demo]);

  // Android's back button closes what is open before it leaves the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (pages.length) { if (pages.at(-1)!.kind === "link") answered(); back(); } else if (tab !== "Lifelog") setTab("Lifelog");
      else return false;
      return true;
    });
    return () => sub.remove();
  }, [pages, tab]);

  const state: State = saved.demo ? { tone: "sample", title: "Sample recordings", detail: "No pendant connected", action: "setup", ring: { share: 0, colour: "none" } }
    : dock(status, now, !!saved.token || saved.freeWhen === "phone");
  const act = (action: NonNullable<State["action"]>) => {
    if (action === "setup") leave().catch(failed);
    else if (action === "cancel") cancelPause().catch(failed);
    else if (action === "pause" || action === "resume") setPaused(action === "pause").catch(failed);
    else if (action === "sync") syncNow();
    else { setConnecting(true); syncNow().finally(() => setConnecting(false)); }
  };
  const signOut = () => {
    setPages((was) => was.filter((page) => page.kind !== "browser"));
    change({ ...saved, token: null });
    if (saved.token) client(saved.address, saved.token)("/api/logout", {}).catch(() => {});
  };
  const over = (page: Page) => {
    switch (page.kind) {
      case "pendant": return <Pendant {...{ state, status, now, saved, change, kept, connecting, act }} colours={c} close={back} mark={() => { library.mark().catch(failed); }}
        settings={() => open({ kind: "settings" })} web={() => open({ kind: "web" })} />;
      case "talk": return <Conversation at={page.at} library={library} playback={playback} colours={c} now={now} close={back} />;
      case "settings": return <Settings {...{ saved, change, status, library, leave }} colours={c} close={back} go={(kind) => open({ kind })} erase={async () => { playback.close(); await erase(); }} />;
      case "erase": return <ErasePage {...{ saved, status, library, connecting }} colours={c} back={back} connect={() => act("connect")}
        done={() => setPages((was) => was.at(-1)?.kind === "erase" ? [...was.slice(0, -1), { kind: "erased" }] : was)} />;
      case "erased": return <Erased {...{ saved, status, library }} colours={c} close={back} />;
      case "clears": return <ClearsPage saved={saved} change={change} colours={c} back={back} />;
      case "speech": return <SpeechPage {...{ saved, change, library }} colours={c} back={back} />;
      case "claude": return <ClaudePage {...{ saved, change, library }} colours={c} back={back} />;
      case "chats": return <Chats library={library} colours={c} now={now} back={back} choose={(id) => { setChat(id); back(); }} gone={(id) => setChat((was) => was === id ? null : was)} />;
      case "export": return <ExportPage library={library} colours={c} back={back} />;
      case "history": return <HistoryPage colours={c} now={now} back={back} />;
      case "web": return <WebApp {...{ saved, change, status, library, now, signOut }} colours={c} close={back} browse={() => open({ kind: "browser" })} relink={() => open({ kind: "link" })} />;
      case "browser": return <Browser saved={saved} colours={c} close={back} signOut={signOut} />;
      case "link": return <LinkUp key={offer?.code} known={saved.address} offer={offer} colours={c} close={() => { answered(); back(); }} done={(address, token) => {
        change({ ...saved, address, token, restore: true, freeWhen: "computer" });
        answered(); back();
      }} />;
    }
  };
  const covered = pages.length > 0;
  const isForest = (page?: Page) => page?.kind === "pendant" || page?.kind === "erased";
  const onForest = isForest(pages.at(-1));

  return <View style={{ flex: 1, backgroundColor: c.bg }}>
    <StatusBar style={onForest || c === dark ? "light" : "dark"} />
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, paddingTop: insets.top }}
      importantForAccessibility={covered ? "no-hide-descendants" : "auto"} accessibilityElementsHidden={covered}>
      {TABS.map(([name]) => <View key={name} style={{ flex: 1, display: name === tab ? "flex" : "none" }}>
        {name === "Lifelog" ? <Lifelog library={library} colours={c} now={now} settings={() => open({ kind: "settings" })} pendant={() => open(saved.demo ? { kind: "settings" } : { kind: "pendant" })} open={(found) => talk(found.start)} />
          : name === "Search" ? <Search library={library} colours={c} now={now} open={talk} ask={(question) => { setHanded({ question }); setTab("Ask"); }} />
          : name === "Ask" ? <Ask {...{ library, now, chat, setChat, handed }} colours={c} open={talk} demo={saved.demo} shown={name === tab} chats={() => open({ kind: "chats" })}
            claude={() => open({ kind: "claude" })} web={() => open({ kind: "web" })} speech={() => open({ kind: "speech" })} />
          : <Reminders library={library} colours={c} now={now} open={talk} />}
      </View>)}
      {!typing && <>
        <View style={[ui.page, { paddingHorizontal: 12, paddingBottom: 10 }]}>
          <Dock state={state} colours={c} connecting={connecting} act={act} playback={playback}
            open={() => open(saved.demo ? { kind: "settings" } : { kind: "pendant" })} openTalk={() => { if (playback.talk) talk(playback.moment); }} />
        </View>
        <View accessibilityRole="tablist" style={{ paddingTop: 4, paddingBottom: Math.max(insets.bottom - 8, 4), borderTopWidth: 1, borderTopColor: c.line, backgroundColor: c.panel }}>
          <View style={[ui.page, { flexDirection: "row", paddingHorizontal: 14 }]}>
            {TABS.map(([name, icon]) => {
              const on = name === tab, colour = on ? c.accent : c.muted;
              return <Pressable key={name} accessibilityRole="tab" accessibilityLabel={name} accessibilityState={{ selected: on }} onPress={() => setTab(name)} style={[ui.center, { flex: 1, minHeight: 52, gap: 3 }]}>
                <Feather name={icon} size={22} color={colour} />
                <Text maxFontSizeMultiplier={1.3} style={{ fontFamily: on ? "Semi" : "Medium", fontSize: 12, lineHeight: 16, color: colour }}>{name}</Text>
              </Pressable>;
            })}
          </View>
        </View>
      </>}
    </KeyboardAvoidingView>
    {pages.map((page, i) => <Over key={`${i}/${page.kind}`} from={page.kind === "pendant" || page.kind === "settings" ? "bottom" : "right"} colour={isForest(page) ? forest : c.bg}>{over(page)}</Over>)}
  </View>;
}
