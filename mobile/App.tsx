import { useFonts } from "expo-font";
import { Brand, Button, dark, fonts, forest, gold, IconButton, light, paper, Signal, ui, type Colours } from "./src/brand";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
  useColorScheme,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { Lifelog } from "./src/Lifelog";
import type { Status } from "./src/engine";
import type { Note } from "./src/queue";
import { client, signIn, tidyAddress } from "./src/server";
import { booted, eraseEverything, recent, start, stop, subscribe, syncNow } from "./src/service";
import { addDemo, removeDemo } from "./src/demo";
import { install, installed, uninstall } from "./src/media";
import { About, YourRecordings } from "./src/Extras";
import { Mishap } from "./src/Mishap";
import { openQueue } from "./src/queue";
import { type Saved, forget, load, save } from "./src/settings";
import { supported as staysOpen } from "./modules/background-sync";
import { computerLine, pendantLine } from "./src/words";

export default function App() {
  const colours = useColorScheme() === "dark" ? dark : light;
  const [ready, fontError] = useFonts(fonts);
  const [saved, setSaved] = useState<Saved | null | undefined>(undefined);

  useEffect(() => {
    booted.then(load).then((found) => {
      setSaved(found);
      if (found) save(found).catch(() => {}); // saved again so it can be read while the phone is locked
    });
  }, []);

  // Syncing follows the sign-in, whichever screen is up.
  useEffect(() => {
    if (saved === undefined) return;
    if (saved?.local) start(saved);
    else stop();
  }, [saved]);

  const change = useCallback((next: Saved) => {
    save(next).then(() => setSaved(next)).catch(() => Alert.alert("Could not save your settings."));
  }, []);

  const fresh = { local: true, address: saved?.address ?? "", token: null, alerts: true, live: false,
    speech: false, restore: true, background: true, demo: false };
  const look = async () => {
    await addDemo(await openQueue());
    change({ ...fresh, freeWhen: "computer", demo: true });
  };
  const leave = async () => {
    await removeDemo(await openQueue());
    await forget();
    setSaved(null);
  };
  const erase = async () => {
    const was = saved;
    await eraseEverything();
    setSaved(null);
    if (was?.token) client(was.address, was.token)("/api/logout", {}).catch(() => {});
  };

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <SafeAreaView edges={["left", "right", "top"]} style={{ flex: 1, backgroundColor: forest }}>
        <Mishap>
        {saved === undefined || (!ready && !fontError) ? (
          <View style={[ui.center, { flex: 1, gap: 24 }]}>
            <Brand width={160} />
            <ActivityIndicator color={gold} />
          </View>
        ) : saved?.local ? (
          <Home saved={saved} change={change} colours={colours} leave={leave} erase={erase} />
        ) : (
          <Welcome colours={colours} begin={freeWhen => change({ ...fresh, freeWhen })}
            look={() => { look().catch(() => Alert.alert("Could not open the sample recordings.")); }} />
        )}
        </Mishap>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function Welcome({ colours: c, begin, look }: { colours: Colours; begin(choice: Saved["freeWhen"]): void; look(): void }) {
  return <ScrollView contentContainerStyle={{ flexGrow: 1 }}>
    <View style={{ paddingHorizontal: 24, paddingTop: 18, paddingBottom: 28, gap: 16, flexGrow: 1, justifyContent: "center" }}>
      <Brand width={145} />
      <Signal />
      <Text style={[ui.title, { fontSize: 39, lineHeight: 44, color: paper }]}>Your Lifelog,{"\n"}on this phone.</Text>
      <Text style={[ui.copy, { color: "#b5c9bf" }]}>Listen, read and search your recordings offline. No computer required.</Text>
    </View>
    <SafeAreaView edges={["bottom"]} style={{ backgroundColor: c.bg, borderTopLeftRadius: 28, borderTopRightRadius: 28 }}>
      <View style={[ui.screen, { gap: 14, paddingBottom: 18 }]}>
        <Text style={[ui.heading, { color: c.ink }]}>Connect your pendant</Text>
        <Text style={[ui.copy, { color: c.muted }]}>Keep it nearby and accept the Bluetooth request. If already paired, forget the old pairing over USB. Button pairing erases recordings.</Text>
        <Text style={[ui.small, { color: c.ink }]}>Phone-only setup frees space on the pendant. Your phone may hold the only copy. Deleting the app can erase it.</Text>
        <Button label="Set up on this phone" icon="bluetooth" colours={c} onPress={() => begin("phone")} />
        <Button label="Keep audio on the pendant too" quiet colours={c} onPress={() => begin("computer")} />
        <Pressable accessibilityRole="button" onPress={look} style={[ui.center, { minHeight: 44 }]}>
          <Text style={[ui.label, { color: c.accent }]}>Look around with sample recordings</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  </ScrollView>;
}

function SignIn({ address: known, done, colours }: { address: string; done: (address: string, token: string) => void; colours: Colours }) {
  const [address, setAddress] = useState(known);
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = [ui.input, { color: colours.ink, borderColor: colours.line, backgroundColor: colours.panel }];

  const go = async () => {
    if (!address.trim() || !passcode) return setProblem("Enter the address and the passcode.");
    if (!/^https:\/\//i.test(address.trim())) {
      const allowed = await new Promise<boolean>(resolve => Alert.alert(
        "Connect over HTTP?", "Anyone able to read this connection could see the passcode, recordings and transcripts. Only continue on a trusted private network.",
        [{ text: "Cancel", style: "cancel", onPress: () => resolve(false) },
          { text: "Connect", onPress: () => resolve(true) }]));
      if (!allowed) return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const tidy = tidyAddress(address);
      done(tidy, await signIn(tidy, passcode));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colours.bg }} behavior="padding">
      <ScrollView contentContainerStyle={ui.screen} keyboardShouldPersistTaps="handled">
        <Text style={[ui.title, { color: colours.ink }]}>Computer backup</Text>
        <Text style={[ui.copy, { color: colours.muted }]}>
          On your computer, turn on Settings → Phone. Enter the address and passcode below. Use HTTPS for encryption.
        </Text>
        <Text style={[ui.label, { color: colours.ink }]}>Address</Text>
        <TextInput style={input} value={address} onChangeText={setAddress} placeholder="192.168.1.20:4748"
          placeholderTextColor={colours.muted} autoCapitalize="none" autoCorrect={false} keyboardType="url"
          accessibilityLabel="Address" />
        <Text style={[ui.label, { color: colours.ink }]}>Passcode</Text>
        <TextInput style={input} value={passcode} onChangeText={setPasscode} secureTextEntry autoCapitalize="none"
          autoCorrect={false} onSubmitEditing={go} returnKeyType="go" accessibilityLabel="Passcode" />
        <Text style={[ui.small, { color: colours.muted }]}>Connecting uploads pending recordings and downloads transcripts, reminders and saved pendant audio to this phone.</Text>
        {problem ? <Text style={[ui.copy, { color: colours.bad }]} accessibilityRole="alert">{problem}</Text> : null}
        <Button label={busy ? "Connecting" : "Connect and sync"} onPress={go} disabled={busy} colours={colours} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Home({ saved, change, colours, leave, erase }: {
  saved: Saved; change: (next: Saved) => void; colours: Colours; leave(): Promise<void>; erase(): Promise<void>;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [open, setOpen] = useState(false);
  const [fetching, setFetching] = useState(false);
  const toggleSpeech = async (on: boolean) => {
    if (on && !installed()) {
      setFetching(true);
      try { await install(); } finally { setFetching(false); }
    }
    change({ ...saved, speech: on });
  };
  // Transcripts already made are kept. Saving the setting also redraws, so the button goes away.
  const removeSpeech = () => {
    try { uninstall(); } catch { return Alert.alert("Could not remove Whisper Tiny."); }
    change({ ...saved, speech: false });
  };
  const [linking, setLinking] = useState(false);
  const [web, setWeb] = useState(false);
  const [page, setPage] = useState<"loading" | "shown" | "unreachable">("loading");
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [history, setHistory] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);

  useEffect(() => subscribe(setStatus), []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (open) recent(12).then(setNotes).catch(() => {});
  }, [open, status?.lastSyncMs]);

  useEffect(() => {
    if (!linking && !web) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { setLinking(false); setWeb(false); return true; });
    return () => sub.remove();
  }, [linking, web]);

  const signOut = () => {
    setWeb(false);
    change({ ...saved, token: null });
    if (saved.token) client(saved.address, saved.token)("/api/logout", {}).catch(() => {});
  };
  // The app has the session as a token; the page needs it as a cookie, and this address swaps one for the other.
  const source = useMemo(
    () => ({ uri: `${saved.address}/api/adopt`, headers: { Authorization: `Bearer ${saved.token}` } }),
    [saved.address, saved.token],
  );
  const second = status && saved.token ? computerLine(status) : null;

  return (
    <View style={{ flex: 1 }}>
      {linking ? <>
        <View style={[ui.between, { padding: 14 }]}><Brand /><IconButton label="Cancel" icon="x" color={paper} onPress={() => setLinking(false)} /></View>
        <SignIn address={saved.address} colours={colours} done={(address, token) => {
          change({ ...saved, address, token, restore: true, freeWhen: "computer" });
          setLinking(false);
        }} />
      </> : web && saved.token ? <View style={{ flex: 1 }}>
        <View style={[ui.between, { padding: 14 }]}><Brand /><IconButton label="Back to phone" icon="x" color={paper} onPress={() => setWeb(false)} /></View>
        {page === "unreachable" ? (
          <View style={[ui.center, { padding: 24, backgroundColor: colours.bg, flex: 1, gap: 16 }]}>
            <Text style={[ui.title, { color: colours.ink, textAlign: "center" }]}>Your computer is out of reach</Text>
            <Text style={[ui.copy, { color: colours.muted, textAlign: "center" }]}>
              Your phone library is available offline. The web client at {saved.address} needs a connection.
            </Text>
            <Button label="Try again" colours={colours} onPress={() => {
              setPage("loading");
              setAttempt((n) => n + 1);
            }} />
          </View>
        ) : (
          <WebView key={attempt} source={source} style={{ flex: 1, backgroundColor: colours.bg }}
            onLoadEnd={() => setPage((was) => (was === "loading" ? "shown" : was))}
            onError={() => setPage("unreachable")}
            onHttpError={(event) => event.nativeEvent.statusCode === 401 && signOut()}
            allowsInlineMediaPlayback mediaPlaybackRequiresUserAction={false} allowsBackForwardNavigationGestures
            pullToRefreshEnabled />
        )}
      </View> : <Lifelog colours={colours} saved={saved} change={change} status={status}
        settings={() => setOpen(true)} web={() => { setPage("loading"); setWeb(true); }} />}
      <Modal visible={open} animationType="slide" transparent onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: "#071d1866" }}>
          <Pressable style={{ flex: 1 }} onPress={() => setOpen(false)} accessibilityLabel="Close" />
          <SafeAreaView edges={["bottom"]} style={{ backgroundColor: colours.bg, maxHeight: "88%", borderTopLeftRadius: 28, borderTopRightRadius: 28 }}>
          <View style={[ui.between, { paddingHorizontal: 22, paddingTop: 20, paddingBottom: 12 }]}>
            <Text style={[ui.title, { color: colours.ink }]}>Settings</Text>
            <IconButton icon="x" label="Close settings" color={colours.ink} fill={colours.wash} onPress={() => setOpen(false)} />
          </View>
          <ScrollView contentContainerStyle={[ui.screen, { paddingTop: 0, gap: 16 }]}>
            {saved.demo ? <View style={{ padding: 20, backgroundColor: forest, borderRadius: 20, gap: 16 }}>
              <Text style={[ui.copy, { color: paper }]}>These recordings are samples: a made-up conversation, read by synthetic voices.</Text>
              <Button yellow label="Set up my pendant" icon="bluetooth" colours={colours}
                onPress={() => { setOpen(false); leave().catch(() => Alert.alert("Could not remove the sample recordings.")); }} />
            </View> : <>
            <View style={{ padding: 20, backgroundColor: forest, borderRadius: 20, gap: 16 }}>
            {status ? (
              <View style={{ gap: 4 }}>
                <Text style={[ui.copy, { color: paper }]}>{pendantLine(status, now)}</Text>
                {second ? <Text style={[ui.copy, { color: "#b5c9bf" }]}>{second}</Text> : null}
                {status.battery !== null ? <Text style={[ui.copy, { color: "#b5c9bf" }]}>Battery {status.battery}%</Text> : null}
                {status.hoursFree !== null ? <Text style={[ui.copy, { color: "#b5c9bf" }]}>Room for {status.hoursFree} more hours</Text> : null}
              </View>
            ) : null}
            <Button yellow icon="refresh-cw" label="Sync now" colours={colours} onPress={() => { syncNow(); }}
              disabled={!status || status?.pendant === "syncing" || status?.pendant === "connecting" || status?.pendant === "looking"} />
            </View>
            <Text style={[ui.label, { color: colours.ink }]}>Computer backup</Text>
            {saved.token ? <>
              <Text style={[ui.small, { color: colours.muted }]}>{saved.address}</Text>
              <View style={ui.row}>
                <Text style={[ui.label, { color: colours.ink, flex: 1 }]}>Download earlier pendant audio</Text>
                <Switch accessibilityLabel="Download earlier pendant audio" value={saved.restore}
                  onValueChange={restore => change({ ...saved, restore })} trackColor={{ true: colours.accent }} />
              </View>
              <Text style={[ui.small, { color: colours.muted }]}>Disconnecting keeps local recordings. Any pending reminder changes for this session will stop syncing.</Text>
              <Button label="Disconnect computer" quiet colours={colours} onPress={() => {
                setOpen(false); signOut();
              }} />
            </> : <Button label="Connect a computer" quiet colours={colours} onPress={() => {
              setOpen(false); setLinking(true);
            }} />}
            <View style={[ui.row, { borderTopColor: colours.line, borderTopWidth: 1, paddingTop: 16 }]}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={[ui.label, { color: colours.ink }]} nativeID="free-label">Free space after saving on this phone</Text>
                <Text style={[ui.small, { color: colours.muted }]}>
                  When on, this phone may hold the only copy. When off, audio stays on the pendant until a computer confirms receipt. Without a backup the pendant can fill up.
                </Text>
              </View>
              <Switch value={saved.freeWhen === "phone"} accessibilityLabelledBy="free-label"
                onValueChange={(on) => on ? Alert.alert("Free space on the pendant?", "After syncing, this phone may hold the only copy of your audio.", [
                  { text: "Cancel", style: "cancel" },
                  { text: "Allow", onPress: () => change({ ...saved, freeWhen: "phone" }) },
                ]) : change({ ...saved, freeWhen: "computer" })}
                trackColor={{ true: colours.accent }} />
            </View>
            <View style={[ui.row, { borderTopColor: colours.line, borderTopWidth: 1, paddingTop: 16 }]}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={[ui.label, { color: colours.ink }]} nativeID="alerts-label">Tell me when syncing stops</Text>
                <Text style={[ui.small, { color: colours.muted }]}>
                  A notification if nothing has come from the pendant for four hours, or it is nearly full. Never at night.
                </Text>
              </View>
              <Switch value={saved.alerts} accessibilityLabelledBy="alerts-label"
                onValueChange={(on) => change({ ...saved, alerts: on })} trackColor={{ true: colours.accent }} />
            </View>
            <View style={[ui.row, { borderTopColor: colours.line, borderTopWidth: 1, paddingTop: 16 }]}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={[ui.label, { color: colours.ink }]} nativeID="speech-label">Transcribe on this phone</Text>
                <Text style={[ui.small, { color: colours.muted }]}>
                  {fetching ? "Downloading Whisper Tiny…" : "Uses Whisper Tiny, a 78 MB download, and some battery. Turn it off to leave transcription to your computer."}
                </Text>
              </View>
              <Switch value={saved.speech} disabled={fetching} accessibilityLabelledBy="speech-label"
                onValueChange={(on) => { toggleSpeech(on).catch(() => Alert.alert("Could not download Whisper Tiny.")); }}
                trackColor={{ true: colours.accent }} />
            </View>
            {installed() && !fetching ? <Button label="Remove Whisper Tiny (78 MB)" quiet colours={colours} onPress={removeSpeech} /> : null}
            <View style={[ui.row, { borderTopColor: colours.line, borderTopWidth: 1, paddingTop: 16 }]}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={[ui.label, { color: colours.ink }]} nativeID="live-label">Sync as you talk (experimental)</Text>
                <Text style={[ui.small, { color: colours.muted }]}>
                  Sync when the pendant hears speech, even with the app in the background. This may use more battery.
                </Text>
              </View>
              <Switch value={saved.live} accessibilityLabelledBy="live-label"
                onValueChange={(on) => { change({ ...saved, live: on }); setTimeout(syncNow, 500); }}
                trackColor={{ true: colours.accent }} />
            </View>
            {staysOpen ? <View style={[ui.row, { borderTopColor: colours.line, borderTopWidth: 1, paddingTop: 16 }]}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={[ui.label, { color: colours.ink }]} nativeID="background-label">Sync in the background</Text>
                <Text style={[ui.small, { color: colours.muted }]}>
                  Keeps the pendant connected while you use other apps. Android shows a notification while this is on.
                </Text>
              </View>
              <Switch value={saved.background} accessibilityLabelledBy="background-label"
                onValueChange={(on) => { change({ ...saved, background: on }); setTimeout(syncNow, 500); }}
                trackColor={{ true: colours.accent }} />
            </View> : null}
            {notes.length ? (
              <View style={[ui.row, { borderTopColor: colours.line, borderTopWidth: 1, paddingTop: 16 }]}>
                <View style={{ flex: 1, gap: 4 }}>
                  <Button quiet label={history ? "Hide sync history" : "Show sync history"} colours={colours} onPress={() => setHistory(!history)} />
                  {history && notes.map((each, index) => (
                    <Text key={index} style={[ui.small, { color: colours.muted }]}>
                      {new Date(each.atMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}  {each.what}
                    </Text>
                  ))}
                </View>
              </View>
            ) : null}
            </>}
            <YourRecordings colours={colours} erase={async () => { setOpen(false); await erase(); }} />
            <About colours={colours} />
          </ScrollView>
        </SafeAreaView>
        </View>
      </Modal>
    </View>
  );
}
