/** The web app on the person's own computer: how much of the phone it has, opening it, and linking to it. */

import { useEffect, useMemo, useState } from "react";
import { Alert, ScrollView, Text, TextInput, View, KeyboardAvoidingView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import { WebView } from "react-native-webview";
import { alive, Button, Card, type Colours, forest, knob, pale, paper, raised, Row, seam, Star, Top, ui } from "./brand";
import { span } from "./dates";
import type { Status } from "./engine";
import { link, type Offer, tidyAddress } from "./server";
import type { Saved } from "./settings";
import type { Library } from "./useLibrary";
import { ago, computerWords } from "./words";

/** The phone in front of the computer, with the same lines on both. */
function Picture() {
  const bar = (x: number, y: number, width: number, height: number, fill: string) => <Rect key={`${x}/${y}`} x={x} y={y} width={width} height={height} rx={height / 2} fill={fill} />;
  return <View accessible={false} style={{ height: 150 }}>
    <Svg width="100%" height={150} viewBox="0 8 326 158">
      <Rect x={70} y={9} width={230} height={141} rx={12} fill={raised} stroke={seam} />
      {[85, 95, 105].map((x) => <Circle key={x} cx={x} cy={21} r={3} fill={seam} />)}
      <Path d="M70 34H300" stroke={seam} />
      {[bar(84, 46, 42, 6, seam), bar(84, 60, 34, 6, seam), bar(84, 74, 38, 6, seam), bar(146, 46, 84, 8, pale), bar(146, 64, 138, 5, "#54705f"),
        bar(146, 76, 118, 5, "#54705f"), bar(146, 96, 70, 8, pale), bar(146, 114, 132, 5, "#54705f"), bar(146, 126, 96, 5, "#54705f")]}
      <Rect x={28} y={38} width={66} height={126} rx={13} fill={forest} stroke={alive} strokeWidth={2} />
      {[bar(38, 54, 30, 7, paper), bar(38, 70, 46, 4, "#54705f"), bar(38, 79, 38, 4, "#54705f"), bar(38, 95, 46, 4, "#54705f"), bar(38, 104, 30, 4, "#54705f"), bar(36, 134, 50, 18, knob)]}
    </Svg>
  </View>;
}

export function WebApp({ saved, change, status, library, colours: c, now, close, browse, relink, signOut }: {
  saved: Saved; change(next: Saved): void; status: Status | null; library: Library; colours: Colours; now: number;
  close(): void; browse(): void; relink(): void; signOut(): void;
}) {
  const insets = useSafeAreaInsets();
  const linked = !!saved.token;
  const { linkState, unsent, totals } = library;
  const lost = status?.computer === "signed_out";
  const reach = linkState === "ok" && status?.computer !== "unreachable" && !lost;
  const whole = reach && !status?.waiting;
  const text = linkState === "ok" ? "Up to date" : linkState === "checking" ? "Checking" : "Saved copy";
  return <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: c.bg }}>
    <Top title="Web app" colours={c} back={close} />
    <ScrollView contentContainerStyle={[ui.page, { gap: 16, paddingHorizontal: 20, paddingBottom: insets.bottom + 20 }]}>
      <View style={{ gap: 14, padding: 18, borderRadius: 26, backgroundColor: c.dock }}>
        <Picture />
        <View style={{ gap: 6 }}>
          <Text style={[ui.heading, { fontSize: 23, lineHeight: 30, color: paper }]}>
            {!linked ? "A second copy, on your computer" : lost ? "This phone is no longer linked" : whole ? "Everything here is there too" : reach || linkState === "checking" ? "Catching up" : "Your computer is out of reach"}
          </Text>
          <Text style={[ui.small, { color: pale }]}>
            {!linked ? "Link the web app to back up every recording, and get summaries, names and answers." : lost ? "Link it again to go on copying. Nothing on this phone is lost."
              : `On your own computer. ${status?.computerMs ? `Last synced ${ago(status.computerMs, now)}.` : "Not synced yet."}`}
          </Text>
        </View>
        {linked && !lost ? <Button look="gold" icon="external-link" label="Open the web app" colours={c} onPress={browse} />
          : <Button look="gold" icon="link" label={lost ? "Link it again" : "Link the web app"} colours={c} onPress={relink} />}
      </View>
      {linked && <>
        <Card colours={c}>
          <Row icon="mic" title="Recordings" detail={`${span(totals.duration)} of audio on this phone`} value={computerWords(status, true)} colours={c} />
          <Row icon="align-left" title="Transcripts and names" value={text} colours={c} />
          <Row icon="check-circle" title="Reminders" value={unsent ? `${unsent} to send` : text} colours={c} last />
        </Card>
        <Card colours={c}>
          <Row icon="download" title="Bring back older audio" detail="When the app is open" on={saved.restore} change={(restore) => change({ ...saved, restore })} colours={c} />
          <Row icon="log-out" title="Disconnect" detail={saved.address.replace(/^https?:\/\//, "")} colours={c} last onPress={() => Alert.alert("Disconnect the web app?",
            "Everything on this phone stays, and so does everything on the computer. New recordings stay on this phone alone.", [
              { text: "Cancel", style: "cancel" }, { text: "Disconnect", style: "destructive", onPress: signOut }])} />
        </Card>
      </>}
      <Text style={[ui.small, { color: c.muted, textAlign: "center" }]}>{linked && !reach && linkState !== "checking" && !lost ? `Tried ${saved.address}. The phone keeps working without it.` : library.claude ? "Your computer writes the summaries. This phone answers questions." : "Your computer writes the summaries and answers."}</Text>
    </ScrollView>
  </View>;
}

/** The web app itself, in the app. */
export function Browser({ saved, colours: c, close, signOut }: { saved: Saved; colours: Colours; close(): void; signOut(): void }) {
  const insets = useSafeAreaInsets();
  const [lost, setLost] = useState(false);
  // The app has the session as a token; the page needs it as a cookie, and this address swaps one for the other.
  const source = useMemo(() => ({ uri: `${saved.address}/api/adopt`, headers: { Authorization: `Bearer ${saved.token}` } }), [saved.address, saved.token]);
  return <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: c.bg }}>
    <Top title="Web app" icon="x" label="Close" colours={c} back={close} />
    {lost ? <View style={[ui.center, { flex: 1, padding: 24, gap: 16 }]}>
      <Text style={[ui.title, { color: c.ink, textAlign: "center" }]}>Your computer is out of reach</Text>
      <Text style={[ui.copy, { color: c.muted, textAlign: "center" }]}>Everything on this phone still works. The web app at {saved.address} needs a connection.</Text>
      <Button label="Try again" colours={c} onPress={() => setLost(false)} />
    </View> : <WebView source={source} style={{ flex: 1, backgroundColor: c.bg }} onError={() => setLost(true)}
      onHttpError={(event) => { if (event.nativeEvent.statusCode === 401) signOut(); }}
      allowsInlineMediaPlayback mediaPlaybackRequiresUserAction={false} allowsBackForwardNavigationGestures pullToRefreshEnabled />}
  </View>;
}

export function LinkUp({ known, offer, done, close, colours: c }: {
  known: string; offer: Offer | null; done(address: string, token: string): void; close(): void; colours: Colours;
}) {
  const insets = useSafeAreaInsets();
  const [address, setAddress] = useState(known);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => setProblem(null), [address, code]);
  const input = [ui.input, { color: c.ink, borderColor: c.line, backgroundColor: c.panel }];

  const go = async () => {
    if (!offer && (!address.trim() || !code.trim())) return setProblem("Enter the address and the code.");
    const addresses = offer?.addresses ?? [tidyAddress(address)];
    if (addresses.some((each) => !/^https:/i.test(each))) {
      const allowed = await new Promise<boolean>((resolve) => Alert.alert(
        "Link over HTTP?", "Anyone able to read this connection could see your recordings and transcripts. Only continue on a trusted private network.",
        [{ text: "Cancel", style: "cancel", onPress: () => resolve(false) }, { text: "Link", onPress: () => resolve(true) }]));
      if (!allowed) return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const found = await link(addresses, offer?.code ?? code);
      done(found.address, found.token);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return <KeyboardAvoidingView behavior="padding" style={{ flex: 1, paddingTop: insets.top, backgroundColor: c.bg }}>
    <Top icon="x" label="Cancel" colours={c} back={close} />
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[ui.page, { gap: 16, paddingHorizontal: 20, paddingTop: 10, paddingBottom: insets.bottom + 20 }]}>
      <Text accessibilityRole="header" style={[ui.title, { fontSize: 31, lineHeight: 38, color: c.ink }]}>{offer ? "Link to this computer?" : "Link the web app"}</Text>
      {offer ? <>
        <Text style={[ui.copy, { color: c.muted }]}>Only continue if you just scanned this code from your own computer.</Text>
        <Card colours={c}>{offer.addresses.map((each, i) => <Row key={each} icon="monitor" title={each} colours={c} last={i === offer.addresses.length - 1} />)}</Card>
      </> : <>
        <Text style={[ui.copy, { color: c.muted }]}>
          On your computer, open Limitful, then Phone, and choose Link your phone. Point this phone’s camera at the code there, or type what it shows.
        </Text>
        <View style={{ gap: 8 }}>
          <Text style={[ui.section, { color: c.muted }]}>Address</Text>
          <TextInput style={input} value={address} onChangeText={setAddress} placeholder="192.168.1.20:4748" placeholderTextColor={c.muted}
            autoCapitalize="none" autoCorrect={false} keyboardType="url" accessibilityLabel="Address" />
        </View>
        <View style={{ gap: 8 }}>
          <Text style={[ui.section, { color: c.muted }]}>Code</Text>
          <TextInput style={input} value={code} onChangeText={setCode} keyboardType="number-pad" placeholder="1234 5678" placeholderTextColor={c.muted}
            autoCorrect={false} onSubmitEditing={go} returnKeyType="go" accessibilityLabel="Code" />
        </View>
      </>}
      <View style={[ui.row, { alignItems: "flex-start", padding: 16, borderRadius: 20, backgroundColor: c.wash }]}>
        <Star size={18} />
        <Text style={[ui.small, { flex: 1, color: c.ink }]}>Everything on this phone is copied to the computer, and its transcripts, reminders and earlier pendant audio come here.</Text>
      </View>
      {problem ? <Text accessibilityRole="alert" style={[ui.copy, { color: c.bad }]}>{problem}</Text> : null}
      <Button label={busy ? "Linking" : "Link and sync"} busy={busy} colours={c} onPress={go} />
    </ScrollView>
  </KeyboardAvoidingView>;
}
