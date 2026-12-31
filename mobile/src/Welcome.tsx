/** Setting up: meet the pendant, choose what counts as a safe copy, then who turns speech into text. */

import Feather from "@expo/vector-icons/Feather";
import { useCallback, useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Linking, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Brand, Button, type Colours, forest, gold, IconButton, knob, pale, paper, Ring, Signal, ui } from "./brand";
import type { FreeWhen } from "./engine";
import { type Speech, SpeechChoice } from "./Keys";
import { look, pair } from "./service";
import { Clears } from "./Preferences";
import type { Saved } from "./settings";

const FREEING = "https://github.com/andreibondarev/limitful/blob/main/docs/pendant.md#moving-a-pendant-to-your-phone-without-erasing-it";

export function Welcome({ colours: c, begin, samples }: {
  colours: Colours; begin(chosen: Pick<Saved, "freeWhen" | "speech" | "hears" | "deepgramKey">): void; samples(): void;
}) {
  const insets = useSafeAreaInsets();
  const short = useWindowDimensions().height < 740;
  const [step, go] = useState<"hello" | "pair" | "copies" | "speech">("hello");
  const [freeWhen, choose] = useState<FreeWhen | null>(null);
  const [speech, setSpeech] = useState<Speech>("phone");
  const [deepgramKey, setKey] = useState<string | null>(null);
  if (step === "pair") return <Pair colours={c} back={() => go("hello")} next={() => go("copies")} />;
  if (step === "copies") return <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom, backgroundColor: c.bg }}>
    <Step n={2} back={() => go("pair")} colours={c} />
    <ScrollView contentContainerStyle={[ui.page, { gap: 26, padding: 20 }]}>
      <View style={{ gap: 10 }}>
        <Text accessibilityRole="header" style={[ui.title, { fontSize: 29, lineHeight: 36, color: c.ink }]}>Your phone keeps it all.{"\n"}Add a second copy?</Text>
        <Text style={[ui.copy, { color: c.muted }]}>The pendant clears audio once it is safely saved. Choose what counts as safe. The web app is optional.</Text>
      </View>
      <Clears value={freeWhen} choose={choose} colours={c} />
    </ScrollView>
    <View style={[ui.page, { paddingHorizontal: 20, paddingBottom: 14 }]}><Button label="Next" disabled={!freeWhen} colours={c} onPress={() => go("speech")} /></View>
  </View>;
  if (step === "speech") return <KeyboardAvoidingView behavior="padding" style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom, backgroundColor: c.bg }}>
    <Step n={3} back={() => go("copies")} colours={c} />
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[ui.page, { gap: 26, padding: 20 }]}>
      <View style={{ gap: 10 }}>
        <Text accessibilityRole="header" style={[ui.title, { fontSize: 29, lineHeight: 36, color: c.ink }]}>Turn speech into text?</Text>
        <Text style={[ui.copy, { color: c.muted }]}>So you can read and search what was said. You can change this in Settings.</Text>
      </View>
      <SpeechChoice value={speech} choose={setSpeech} deepgramKey={deepgramKey} keep={setKey} off={["Not now", "Recordings stay as sound."]} colours={c} />
    </ScrollView>
    <View style={[ui.page, { paddingHorizontal: 20, paddingBottom: 14 }]}><Button label="Start my Lifelog" disabled={speech === "deepgram" && !deepgramKey} colours={c}
      onPress={() => begin({ freeWhen: freeWhen!, speech: speech !== "off", hears: speech === "deepgram" ? "deepgram" : "phone", deepgramKey })} /></View>
  </KeyboardAvoidingView>;
  return <ScrollView style={{ backgroundColor: forest }} contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top, paddingBottom: insets.bottom }}>
    <View style={{ paddingHorizontal: 24, paddingTop: 14 }}><Brand width={122} /></View>
    <View style={{ flex: 1, minHeight: short ? 180 : 260, justifyContent: "center" }}><Signal height={short ? 180 : 300} /></View>
    <View style={[ui.page, { gap: 14, paddingHorizontal: 24, paddingBottom: 30 }]}>
      <Text accessibilityRole="header" style={[ui.title, { fontSize: 32, lineHeight: 39, color: paper }]}>Your pendant listens.{"\n"}Your phone remembers.</Text>
      <Text style={[ui.copy, { color: pale }]}>Control the pendant, replay the day and find what was said. It all works without a computer or a connection.</Text>
    </View>
    <View style={[ui.page, { gap: 6, paddingHorizontal: 20, paddingBottom: 12 }]}>
      <Button look="gold" icon="bluetooth" label="Connect my pendant" colours={c} onPress={() => go("pair")} />
      <Button look="bare" label="Try it with sample recordings" colours={c} onPress={samples} />
    </View>
  </ScrollView>;
}

function Step({ n, back, colours: c, onForest }: { n: number; back(): void; colours: Colours; onForest?: boolean }) {
  return <View style={[ui.row, ui.page, { gap: 14, paddingHorizontal: 20, paddingVertical: 6 }]}>
    <IconButton icon="arrow-left" label="Back" color={onForest ? paper : c.ink} fill={onForest ? knob : c.wash} onPress={back} />
    <Text style={[ui.small, { color: onForest ? pale : c.muted }]}>Step {n} of 3</Text>
  </View>;
}

function Pair({ colours: c, back, next }: { colours: Colours; back(): void; next(): void }) {
  const insets = useSafeAreaInsets();
  const [state, setState] = useState<"looking" | "found" | "missing" | "pairing">("looking");
  const [problem, setProblem] = useState("");
  const here = useRef(true);
  const seek = useCallback(async () => {
    setState("looking");
    setProblem("");
    try {
      const found = await look();
      if (here.current) setState(found ? "found" : "missing");
    } catch (error) {
      if (here.current) { setState("missing"); setProblem(error instanceof Error ? error.message : String(error)); }
    }
  }, []);
  useEffect(() => { here.current = true; seek(); return () => { here.current = false; }; }, [seek]);
  const join = async () => {
    setState("pairing");
    setProblem("");
    try {
      await pair();
      if (here.current) next();
    } catch (error) {
      if (here.current) { setState("found"); setProblem(error instanceof Error ? error.message : String(error)); }
    }
  };
  const [title, about] = {
    looking: ["Looking for your pendant", "Switch it on and keep it close to this phone."],
    found: ["Found your pendant", "Tap Pair, then accept when your phone asks."],
    missing: ["No pendant found", "Check that it has charge and is switched on, and bring it close."],
    pairing: ["Pairing", "Accept when your phone asks."],
  }[state];
  return <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom, backgroundColor: forest }}>
    <Step n={1} back={back} colours={c} onForest />
    <ScrollView contentContainerStyle={{ flexGrow: 1 }}>
      <View style={[ui.center, { flex: 1, gap: 34, paddingHorizontal: 32, paddingVertical: 24 }]}>
        <Ring size={168} thick={3} share={0} track="#76be9e80" star={state === "missing" ? "#8fa398" : gold} />
        <View accessible accessibilityLiveRegion="polite" style={{ gap: 10 }}>
          <Text accessibilityRole="header" style={[ui.title, { fontSize: 32, lineHeight: 39, color: paper, textAlign: "center" }]}>{title}</Text>
          <Text style={[ui.copy, { color: pale, textAlign: "center" }]}>{about}</Text>
        </View>
      </View>
      <View style={[ui.page, { paddingHorizontal: 20, paddingBottom: 16, gap: 12 }]}>
        {!!problem && <Text accessibilityRole="alert" style={[ui.copy, { fontSize: 16, lineHeight: 22, color: gold, textAlign: "center" }]}>{problem}</Text>}
        <View style={{ flexDirection: "row", gap: 12, padding: 16, borderRadius: 20, backgroundColor: "#1d2e26" }}>
          <Feather name="alert-circle" size={20} color={gold} />
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={[ui.label, { fontSize: 16, color: paper }]}>Used it with a computer or another phone?</Text>
            <Text style={[ui.small, { color: pale }]}>Make the pendant forget that one first, over USB. Holding its button to pair erases what is on it.</Text>
            <Pressable accessibilityRole="link" hitSlop={10} onPress={() => { Linking.openURL(FREEING).catch(() => {}); }}><Text style={[ui.section, { color: gold }]}>Show me how</Text></Pressable>
          </View>
        </View>
      </View>
    </ScrollView>
    <View style={[ui.page, { gap: 6, paddingHorizontal: 20, paddingBottom: 14 }]}>
      {state === "missing" ? <>
        <Button look="gold" icon="refresh-cw" label="Look again" colours={c} onPress={seek} />
        <Button look="bare" label="Go on without it for now" colours={c} onPress={next} />
      </> : <Button look="gold" icon="bluetooth" label={state === "pairing" ? "Pairing" : "Pair"} busy={state === "pairing"} disabled={state === "looking"} colours={c} onPress={join} />}
    </View>
  </View>;
}
