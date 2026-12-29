/** The parts of Settings that are not about syncing: taking recordings elsewhere, erasing them, and about the app. */

import Constants from "expo-constants";
import { useEffect, useState } from "react";
import { Alert, Linking, Pressable, Text, View } from "react-native";
import Feather from "@expo/vector-icons/Feather";

import { type Colours, ui } from "./brand";
import type { Month } from "./library";
import { openQueue } from "./queue";
import { exportMonth } from "./share";
import { megabytes, monthName } from "./words";

const say = (error: unknown) => Alert.alert("Limitful", error instanceof Error ? error.message : String(error));

export function YourRecordings({ colours: c, erase }: { colours: Colours; erase(): Promise<void> }) {
  const [months, setMonths] = useState<Month[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState(0);
  useEffect(() => { openQueue().then((queue) => queue.library.months()).then(setMonths).catch(() => {}); }, []);

  const save = async (month: Month) => {
    setBusy(month.month);
    setDone(0);
    try {
      const problems = await exportMonth(month, (count) => { if (count % 10 === 0) setDone(count); });
      if (problems) Alert.alert("Export", `${problems} recording${problems === 1 ? "" : "s"} had no readable audio. They are listed in the file.`);
    } catch (error) {
      say(error);
    } finally {
      setBusy(null);
    }
  };
  const ask = () => Alert.alert("Erase everything on this phone?",
    "Recordings, transcripts, reminders and settings will be removed. This may be your only copy, and it cannot be undone. Copies on the pendant or a computer stay there.", [
      { text: "Cancel", style: "cancel" },
      { text: "Erase everything", style: "destructive", onPress: () => { erase().catch(say); } },
    ]);

  return <View style={{ borderTopColor: c.line, borderTopWidth: 1, paddingTop: 16, gap: 10 }}>
    <Text style={[ui.label, { color: c.ink }]}>Export recordings</Text>
    <Text style={[ui.small, { color: c.muted }]}>
      {months.length ? "A zip file for each month, with the audio, transcripts and reminders. Save it somewhere other than this phone." : "Nothing to export yet."}
    </Text>
    {months.map((month) => <Pressable key={month.month} accessibilityRole="button" disabled={!!busy} onPress={() => save(month)}
      accessibilityLabel={`Export ${monthName(month.month)}`} style={[ui.between, { minHeight: 48, opacity: busy && busy !== month.month ? 0.45 : 1 }]}>
      <View style={{ flex: 1 }}>
        <Text style={[ui.copy, { color: c.ink }]}>{monthName(month.month)}</Text>
        <Text style={[ui.small, { color: c.muted }]}>
          {busy === month.month ? `Preparing ${done} of ${month.total}…` : `${month.total} recording${month.total === 1 ? "" : "s"}  ·  ${megabytes(month.bytes)}`}
        </Text>
      </View>
      <Feather name="share" size={19} color={c.accent} />
    </Pressable>)}
    <Pressable accessibilityRole="button" onPress={ask} disabled={!!busy} style={{ minHeight: 44, justifyContent: "center" }}>
      <Text style={[ui.label, { color: c.bad }]}>Erase everything on this phone</Text>
    </Pressable>
  </View>;
}

const LINKS = [
  ["Privacy policy", "https://limitful.ai/privacy.html"],
  ["Guide", "https://github.com/andreibondarev/limitful/blob/main/docs/guide.md#the-phone-app-experimental"],
  ["Source code and licences", "https://github.com/andreibondarev/limitful"],
  ["Report a problem", "https://github.com/andreibondarev/limitful/issues/new/choose"],
] as const;

export function About({ colours: c }: { colours: Colours }) {
  return <View style={{ borderTopColor: c.line, borderTopWidth: 1, paddingTop: 16 }}>
    <Text style={[ui.label, { color: c.ink }]}>About Limitful</Text>
    {LINKS.map(([label, url]) => <Pressable key={url} accessibilityRole="link" onPress={() => { Linking.openURL(url).catch(say); }}
      style={[ui.between, { minHeight: 46 }]}>
      <Text style={[ui.copy, { color: c.accent }]}>{label}</Text>
      <Feather name="external-link" size={16} color={c.muted} />
    </Pressable>)}
    <Text style={[ui.small, { color: c.muted }]}>
      Version {Constants.expoConfig?.version}. Free and open source, MIT licence. Not affiliated with or endorsed by Limitless or Meta.
    </Text>
  </View>;
}
