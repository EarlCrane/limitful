/** Who turns speech into text and who writes the summaries, with the person's own keys. Each choice says what leaves the phone. */

import { useEffect, useState } from "react";
import { Alert, Linking, Pressable, Text, TextInput, View } from "react-native";
import { Button, Card, type Colours, Row, ui } from "./brand";
import { type Model, models } from "./claude";
import { check } from "./deepgram";
import { installed, modelSize, uninstall } from "./media";
import { Choices, Page } from "./Preferences";
import type { Saved } from "./settings";
import { failed, type Library } from "./useLibrary";

const visit = (url: string) => { Linking.openURL(url).catch(failed); };

/** Paste a key. It is tried before it is kept. */
function KeyField({ name, company = name, where, test, keep, colours: c }: {
  name: string; company?: string; where: string; test(key: string): Promise<unknown>; keep(key: string): void; colours: Colours;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const save = async () => {
    const key = text.trim();
    setBusy(true);
    setProblem("");
    try {
      await test(key);
      keep(key);
      setText("");
    } catch (error) {
      setProblem((error instanceof Error ? error.message : String(error)).replace(" Check it in Settings.", ""));
    } finally {
      setBusy(false);
    }
  };
  return <View style={{ gap: 12 }}>
    <TextInput value={text} onChangeText={(next) => { setText(next); setProblem(""); }} placeholder={`Paste your ${name} key`} placeholderTextColor={c.muted} accessibilityLabel={`${name} key`}
      secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" textContentType="none" returnKeyType="done" onSubmitEditing={() => { if (text.trim() && !busy) save(); }}
      style={[ui.input, { color: c.ink, borderColor: c.line, backgroundColor: c.panel }]} />
    {!!problem && <Text accessibilityRole="alert" style={[ui.small, { color: c.bad }]}>{problem}</Text>}
    <Button label={busy ? "Checking the key" : "Save key"} busy={busy} disabled={!text.trim()} colours={c} onPress={() => { save(); }} />
    <Pressable accessibilityRole="link" hitSlop={10} onPress={() => visit(where)}><Text style={[ui.section, { color: c.accent, textAlign: "center" }]}>Get a key from {company}</Text></Pressable>
  </View>;
}

export type Speech = "phone" | "deepgram" | "off";

/** The three answers to who turns speech into text. */
export function SpeechChoice({ value, choose, deepgramKey, keep, off, colours: c }: {
  value: Speech; choose(value: Speech): void; deepgramKey: string | null; keep(key: string): void; off: [title: string, about: string]; colours: Colours;
}) {
  return <View style={{ gap: 18 }}>
    <Choices value={value} choose={choose} colours={c} options={[
      ["phone", "smartphone", "On this phone", `Private and free, and works offline. It runs while the app is open, and while the phone charges.`, `A ${modelSize} download, once.`],
      ["deepgram", "cloud", "Deepgram", "Faster and more accurate. Your audio is sent to Deepgram, a company that turns speech into text.", "Needs your own key. Deepgram charges you by the minute."],
      ["off", "slash", ...off],
    ]} />
    {value === "deepgram" && !deepgramKey && <KeyField name="Deepgram" where="https://console.deepgram.com/signup" test={check} keep={keep} colours={c} />}
    {value === "deepgram" && <Text style={[ui.small, { color: c.muted }]}>
      {deepgramKey ? "Your key is saved on this phone. " : ""}Limitful asks Deepgram not to train its models on your audio.
    </Text>}
  </View>;
}

export function SpeechPage({ saved, change, library, colours: c, back }: { saved: Saved; change(next: Saved): void; library: Library; colours: Colours; back(): void }) {
  const { speech } = library;
  const [value, setValue] = useState<Speech>(speech.on ? saved.hears : "off");
  const [stored, setStored] = useState(installed);
  useEffect(() => setStored(installed()), [speech.state, value]);
  const choose = (next: Speech) => {
    setValue(next);
    if (next === "off") change({ ...saved, speech: false });
    else if (next === "phone") change({ ...saved, speech: true, hears: "phone" });
    // Without a key, nothing changes until there is one.
    else if (saved.deepgramKey) change({ ...saved, speech: true, hears: "deepgram" });
  };
  return <Page title="Speech into text" about="So you can read and search what was said." colours={c} back={back}>
    <SpeechChoice value={value} choose={choose} deepgramKey={saved.deepgramKey} colours={c}
      off={["Off", saved.token ? "This phone leaves it to your computer." : "Recordings stay as sound."]}
      keep={(deepgramKey) => change({ ...saved, speech: true, hears: "deepgram", deepgramKey })} />
    {speech.state === "downloading" && <Text accessibilityLiveRegion="polite" style={[ui.small, { color: c.accent }]}>Downloading, {speech.size}. Keep the app open.</Text>}
    {!!speech.problem && <View style={{ gap: 10 }}>
      <Text accessibilityRole="alert" style={[ui.small, { color: c.bad }]}>{speech.problem}</Text>
      <Button look="quiet" label="Try again" colours={c} onPress={library.startSpeech} />
    </View>}
    {(!!saved.deepgramKey || stored && value !== "phone") && <Card colours={c}>
      {stored && value !== "phone" && <Row icon="trash-2" title="Remove the speech model" detail={modelSize} colours={c} last={!saved.deepgramKey}
        onPress={() => { try { uninstall(); setStored(installed()); } catch (error) { failed(error); } }} />}
      {!!saved.deepgramKey && <Row icon="key" title="Remove the Deepgram key" colours={c} last onPress={() => {
        // Never on to the phone by itself: that would begin a large download.
        const using = speech.on && saved.hears === "deepgram";
        change({ ...saved, deepgramKey: null, hears: "phone", speech: using ? false : saved.speech });
        if (value === "deepgram") setValue("off");
      }} />}
    </Card>}
  </Page>;
}

export function ClaudePage({ saved, change, library, colours: c, back }: { saved: Saved; change(next: Saved): void; library: Library; colours: Colours; back(): void }) {
  const [list, setList] = useState<Model[]>([]);
  const key = saved.claudeKey;
  useEffect(() => {
    if (!key) return;
    let active = true;
    models(key, saved.claudeModel).then((found) => { if (active) setList(found); }).catch(() => {});
    return () => { active = false; };
  }, [key]);
  // The one in use is always on the list, even if a newer one has taken its place.
  const shown = list.length && !list.some((model) => model.id === saved.claudeModel) ? [...list, { id: saved.claudeModel, name: saved.claudeModel }] : list;
  return <Page title="Summaries and answers" colours={c} back={back}
    about="Claude writes titles, summaries, a recap of each day and suggested reminders, and answers questions about what was said.">
    <Text style={[ui.small, { color: c.muted }]}>
      The text of your conversations is sent to Anthropic, the company that makes Claude. The audio is not. You need your own key, and Anthropic charges your account for what is used.
      {saved.token ? " Your computer keeps writing these too. This phone fills in what it has not done after a day, and answers your questions." : " The last seven days are written up by themselves. For an older conversation, open it and tap Summarise."}
    </Text>
    {!key ? <KeyField name="Claude" company="Anthropic" where="https://platform.claude.com/settings/keys" test={(typed) => models(typed)} keep={(claudeKey) => change({ ...saved, claudeKey })} colours={c} /> : <>
      {!!library.claudeProblem && <Text accessibilityRole="alert" style={[ui.small, { color: c.bad }]}>{library.claudeProblem}</Text>}
      {shown.length > 0 && <Card title="Model" colours={c}>
        {shown.map((model, i) => <Row key={model.id} title={model.name} value={model.id === saved.claudeModel ? "In use" : undefined} colours={c} last={i === shown.length - 1}
          onPress={() => { if (model.id !== saved.claudeModel) change({ ...saved, claudeModel: model.id }); }} />)}
      </Card>}
      <Card colours={c}>
        <Row icon="key" title="Remove the key" detail="What has been written stays" colours={c} last onPress={() => Alert.alert("Remove the Claude key?", "There will be no new summaries or answers from this phone.", [
          { text: "Cancel", style: "cancel" }, { text: "Remove", style: "destructive", onPress: () => change({ ...saved, claudeKey: null }) }])} />
      </Card>
    </>}
  </Page>;
}
