/** Erasing the pendant: what goes and what stays, a button to hold, and what the pendant said afterwards. */

import Feather from "@expo/vector-icons/Feather";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Alert, Animated, Easing, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { alive, Button, Card, type Colours, forest, gold, type IconName, pale, paper, raised, Ring, Star, Top, ui } from "./brand";
import { span } from "./dates";
import type { Status } from "./engine";
import { Station, Way } from "./Pendant";
import { checkPendant, erasePendant, syncNow } from "./service";
import type { Saved } from "./settings";
import type { Library } from "./useLibrary";
import { audioLength, computerWords, eraseStep, keepsAll, storedWords } from "./words";

const HOLD_MS = 2000, CHECK_MS = 10_000;
const red = "#aa3825", deepRed = "#7d2418";

function Copy({ icon, name, detail, fate, going, last, colours: c }: {
  icon: IconName | "star"; name: string; detail: string; fate?: string; going?: boolean; last?: boolean; colours: Colours;
}) {
  return <View accessible accessibilityLabel={[name, detail, fate].filter(Boolean).join(", ")}
    style={{ flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, paddingVertical: 13, borderBottomWidth: last ? 0 : 1, borderBottomColor: c.line }}>
    <View style={[ui.center, { width: 22 }]}>{icon === "star" ? <Star size={22} colour={c.bg === paper ? "#b98a10" : gold} /> : <Feather name={icon} size={20} color={c.accent} />}</View>
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={[ui.label, { color: c.ink }]}>{name}</Text>
      <Text style={[ui.small, { color: c.muted }]}>{detail}</Text>
    </View>
    {!!fate && <Text style={[ui.section, { color: going ? c.bad : c.accent }]}>{fate}</Text>}
  </View>;
}

function Notice({ icon, title, children, fill, color, line }: { icon: IconName; title: string; children?: ReactNode; fill: string; color: string; line?: string }) {
  return <View accessible accessibilityLiveRegion="polite" style={{ flexDirection: "row", gap: 12, padding: 16, borderRadius: 22, backgroundColor: fill, borderWidth: line ? 1 : 0, borderColor: line }}>
    <Feather name={icon} size={20} color={color} style={{ marginTop: 1 }} />
    <View style={{ flex: 1, gap: 4 }}>
      <Text style={[ui.section, { fontFamily: "Semi", color }]}>{title}</Text>
      {!!children && <Text style={[ui.small, { color }]}>{children}</Text>}
    </View>
  </View>;
}

/** Does nothing until it has been held for two seconds. A screen reader cannot hold, so it is asked instead. */
function HoldButton({ fire }: { fire(): void }) {
  const [held, setHeld] = useState(false);
  const [fill] = useState(() => new Animated.Value(0));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null), asking = useRef(false);
  const latest = useRef(fire);
  latest.current = fire;
  const drop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    fill.stopAnimation();
    fill.setValue(0);
    setHeld(false);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const hold = () => {
    drop();
    setHeld(true);
    Animated.timing(fill, { toValue: 1, duration: HOLD_MS, easing: Easing.linear, useNativeDriver: false }).start();
    timer.current = setTimeout(() => { drop(); latest.current(); }, HOLD_MS);
  };
  const ask = () => {
    if (asking.current) return;
    asking.current = true;
    const over = () => { asking.current = false; };
    Alert.alert("Erase the pendant?", "This deletes the audio stored on it. You can’t undo it.", [
      { text: "Cancel", style: "cancel", onPress: over },
      { text: "Erase", style: "destructive", onPress: () => { over(); latest.current(); } },
    ], { onDismiss: over });
  };
  return <Pressable accessibilityRole="button" accessibilityLabel="Erase the pendant" accessibilityHint="Asks you to confirm"
    accessibilityActions={[{ name: "activate" }]} onAccessibilityAction={ask}
    onPress={() => { AccessibilityInfo.isScreenReaderEnabled().then((on) => { if (on) ask(); }).catch(() => {}); }}
    onPressIn={hold} onPressOut={drop} pressRetentionOffset={20}
    style={[ui.center, { minHeight: 54, borderRadius: 27, overflow: "hidden", backgroundColor: red }]}>
    <Animated.View style={{ position: "absolute", left: 0, top: 0, bottom: 0, backgroundColor: deepRed,
      width: fill.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }) }} />
    <View style={ui.row}>
      <Feather name="trash-2" size={18} color={paper} />
      <Text style={[ui.label, { color: paper }]}>{held ? "Keep holding" : "Hold to erase"}</Text>
    </View>
  </Pressable>;
}

export function ErasePage({ saved, status, library, connecting, connect, done, back, colours: c }: {
  saved: Saved; status: Status | null; library: Library; connecting: boolean; colours: Colours;
  connect(): void; done(): void; back(): void;
}) {
  const insets = useSafeAreaInsets();
  const [without, setWithout] = useState(false);
  const [copying, setCopying] = useState(false);
  const [tried, setTried] = useState(false); // copying first, which did not bring all of it
  const [problem, setProblem] = useState("");
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    checkPendant();
    const timer = setInterval(checkPendant, CHECK_MS);
    return () => { here.current = false; clearInterval(timer); };
  }, []);

  const step = eraseStep(status, copying, without), safe = keepsAll(status);
  useEffect(() => { if (safe) setTried(false); }, [safe]);
  const copy = async () => {
    setProblem("");
    setCopying(true);
    await syncNow();
    await checkPendant();
    if (!here.current) return;
    setCopying(false);
    setTried(true);
  };
  const erase = async () => {
    setProblem("");
    try {
      await erasePendant(safe);
      if (here.current) done();
    } catch (error) {
      if (here.current) setProblem(error instanceof Error ? error.message : String(error));
    }
  };

  const said = problem || (tried && step === "copy first" ? "Not all of it could be copied. Keep the pendant close and try again." : "");
  const on = storedWords(status), away = step === "away";
  const missing = status?.uncopied == null ? "" : audioLength(status.uncopied);
  const toGo = status?.pendant === "syncing" && status.total ? `${audioLength(status.total - status.received)} to go.` : "";
  const notice = step === "erasing" ? <Notice icon="loader" title="Erasing" fill={c.wash} color={c.ink}>Keep the pendant close. This page says when the pendant confirms it.</Notice>
    : away ? <Notice icon="bluetooth" title="Not connected" fill={gold} color={forest}>Bring the pendant close to this phone to erase it.</Notice>
    : step === "checking" ? <Notice icon="loader" title="Checking what’s on it" fill={c.wash} color={c.ink} />
    : step === "copying" ? <Notice icon="download" title="Copying to your phone" fill={c.wash} color={c.ink}>{`${toGo} Nothing is erased until you say so.`.trim()}</Notice>
    : step === "empty" ? <Notice icon="check-circle" title="The pendant is already empty" fill={c.wash} color={c.ink}>There is nothing on it to erase.</Notice>
    : safe ? <Notice icon="check-circle" title="Everything is on your phone" fill={c.wash} color={c.ink}>Anything it records before you erase is copied first.</Notice>
    : <Notice icon="alert-circle" title={missing ? `${missing} isn’t on your phone yet` : "Some of it may not be on your phone"} fill={c.mark} color={c.ink}>
        {without ? "If you erase now, it’s gone for good." : "Copy it first to keep it. If you erase now, it’s gone for good."}
      </Notice>;

  return <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: c.bg }}>
    <Top back={without ? () => setWithout(false) : back} colours={c} />
    <ScrollView contentContainerStyle={[ui.page, { gap: 18, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 20 }]}>
      <View style={{ gap: 6 }}>
        <Text accessibilityRole="header" style={[ui.title, { fontSize: 29, lineHeight: 36, color: c.ink }]}>Erase the pendant?</Text>
        <Text style={[ui.copy, { color: c.muted }]}>This deletes the audio stored on the pendant. You can’t undo it.</Text>
      </View>
      <Card colours={c}>
        <Copy icon="star" name="Pendant" colours={c} going fate={away || step === "checking" || step === "empty" ? undefined : step === "erasing" ? "Erasing" : "Will be erased"}
          detail={!on ? "Not known yet" : away ? `${on} when last connected` : on} />
        <Copy icon="smartphone" name="This phone" colours={c} fate="Stays" last={!saved.token}
          detail={library.totals.duration ? `${span(library.totals.duration)} of audio` : "No audio yet"} />
        {!!saved.token && <Copy icon="monitor" name="Web app" colours={c} fate="Stays" last detail={computerWords(status, true)} />}
      </Card>
      {notice}
      {!!said && step !== "erasing" && step !== "copying" && <Text accessibilityRole="alert" style={[ui.small, { color: c.bad }]}>{said}</Text>}
    </ScrollView>
    <View style={[ui.page, { gap: 8, paddingHorizontal: 20, paddingTop: 8, paddingBottom: Math.max(20, insets.bottom + 10) }]}>
      {away ? <Button look="ink" icon="bluetooth" label={connecting ? "Connecting" : "Connect"} busy={connecting} colours={c} onPress={connect} />
        : step === "erasing" ? <Button label="Erasing" busy colours={c} onPress={() => {}} />
        : step === "copying" ? <Button icon="download" label="Copying" busy colours={c} onPress={() => {}} />
        : step === "copy first" ? <>
          <Button icon="download" label="Copy it first" colours={c} onPress={() => { copy(); }} />
          <Pressable accessibilityRole="button" onPress={() => { setProblem(""); setWithout(true); }} style={({ pressed }) => [ui.center, { minHeight: 48, opacity: pressed ? 0.6 : 1 }]}>
            <Text style={[ui.label, { color: c.bad }]}>Erase without copying</Text>
          </Pressable>
        </> : step === "hold" ? <>
          <Text style={[ui.small, { color: c.muted, textAlign: "center" }]}>Hold for two seconds to erase</Text>
          <HoldButton key={safe ? "safe" : "without"} fire={() => { erase(); }} />
        </> : null}
    </View>
  </View>;
}

/** Shown only once the pendant itself has said the audio is gone. */
export function Erased({ saved, status, library, close, colours }: { saved: Saved; status: Status | null; library: Library; colours: Colours; close(): void }) {
  const insets = useSafeAreaInsets();
  const room = status?.hoursFree == null ? "" : ` There’s room for ${Math.floor(status.hoursFree)} hours.`;
  return <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: forest }}>
    <ScrollView contentContainerStyle={[ui.page, { flexGrow: 1, paddingHorizontal: 20 }]}>
      <View style={[ui.center, { flex: 1, gap: 26, paddingVertical: 24 }]}>
        <Ring size={172} thick={6} share={1} colour={alive} />
        <View accessible accessibilityLiveRegion="polite" style={{ alignItems: "center", gap: 6 }}>
          <Text accessibilityRole="header" style={[ui.title, { fontSize: 31, color: paper, textAlign: "center" }]}>The pendant is empty</Text>
          <Text style={[ui.small, { fontSize: 16, lineHeight: 22, color: pale, textAlign: "center" }]}>
            {(status?.pausedMs != null ? "It’s still paired with this phone, and still paused." : "It’s still paired with this phone and recording again.") + room}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", paddingHorizontal: 6, paddingVertical: 16, borderRadius: 22, backgroundColor: raised }}>
        <Station name="Pendant" detail="Empty"><Star size={24} /></Station>
        <Way open />
        <Station name="Phone" detail={library.totals.duration ? span(library.totals.duration) : "No audio yet"}><Feather name="smartphone" size={20} color={paper} /></Station>
        {!!saved.token && <><Way open={status?.computer !== "unreachable" && status?.computer !== "signed_out"} />
          <Station name="Web app" detail={computerWords(status, true)}><Feather name="monitor" size={20} color={paper} /></Station></>}
      </View>
    </ScrollView>
    <View style={[ui.page, { paddingHorizontal: 20, paddingTop: 14, paddingBottom: Math.max(20, insets.bottom + 10) }]}>
      <Button look="gold" label="Done" colours={colours} onPress={close} />
    </View>
  </View>;
}
