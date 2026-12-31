import { useFonts } from "expo-font";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Appearance, AppState, Linking, useColorScheme, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { Brand, dark, fonts, forest, gold, light, ui } from "./src/brand";
import { addDemo, removeDemo } from "./src/demo";
import { Home } from "./src/Home";
import { Mishap } from "./src/Mishap";
import prompts from "./src/prompts.json";
import { openQueue } from "./src/queue";
import { client, type Offer, readOffer } from "./src/server";
import { booted, eraseEverything, start, stop } from "./src/service";
import { forget, load, type Saved, save } from "./src/settings";
import { Welcome } from "./src/Welcome";

const FRESH: Saved = { local: true, address: "", token: null, freeWhen: "computer", alerts: true, live: false, light: null,
  speech: false, hears: "phone", deepgramKey: null, claudeKey: null, claudeModel: prompts.model, restore: true, background: true, theme: "system", demo: false };

export default function App() {
  const [ready, fontError] = useFonts(fonts);
  const [saved, setSaved] = useState<Saved | null | undefined>(undefined);
  const system = useColorScheme(), theme = saved?.theme ?? "system";
  const colours = (theme === "system" ? system : theme) === "dark" ? dark : light;

  // Alerts, menus and the keyboard belong to the phone, so it is told too. Told again on coming
  // to the front: an iPhone that started the app for a background sync had no window to colour.
  useEffect(() => {
    const tell = () => Appearance.setColorScheme(theme === "system" ? "unspecified" : theme);
    tell();
    const sub = AppState.addEventListener("change", (state) => { if (state === "active") tell(); });
    return () => sub.remove();
  }, [theme]);

  useEffect(() => {
    booted.then(load).then((found) => {
      setSaved(found);
      if (found) save(found).catch(() => {}); // saved again so it can be read while the phone is locked
    });
  }, []);

  // The camera read the code on the computer's screen, which opened the app with it.
  const [offer, setOffer] = useState<Offer | null>(null);
  useEffect(() => {
    const take = (url?: string | null) => { const found = readOffer(url); if (found) setOffer(found); };
    Linking.getInitialURL().then(take).catch(() => {});
    const sub = Linking.addEventListener("url", ({ url }) => take(url));
    return () => sub.remove();
  }, []);
  const ownRecordings = saved?.local && !saved.demo;
  useEffect(() => {
    if (!offer || saved === undefined || ownRecordings) return;
    setOffer(null);
    Alert.alert("Set up your pendant first", "Then point the camera at the code again to link this phone.");
  }, [offer, saved, ownRecordings]);

  // Syncing follows the settings, whichever page is up.
  useEffect(() => {
    if (saved === undefined) return;
    if (saved?.local) start(saved);
    else stop();
  }, [saved]);

  const change = useCallback((next: Saved) => {
    save(next).then(() => setSaved(next)).catch(() => Alert.alert("Could not save your settings."));
  }, []);
  const samples = async () => {
    await addDemo(await openQueue());
    change({ ...FRESH, demo: true });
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

  return <SafeAreaProvider>
    <StatusBar style="light" />
    <View style={{ flex: 1, backgroundColor: forest }}>
      <Mishap>
        {saved === undefined || (!ready && !fontError) ? <View style={[ui.center, { flex: 1, gap: 24 }]}>
          <Brand width={160} />
          <ActivityIndicator color={gold} />
        </View> : saved?.local ? <Home saved={saved} change={change} colours={colours} leave={leave} erase={erase} offer={offer} answered={() => setOffer(null)} />
          : <Welcome colours={colours} begin={(chosen) => change({ ...FRESH, ...chosen })}
            samples={() => { samples().catch(() => Alert.alert("Could not open the sample recordings.")); }} />}
      </Mishap>
    </View>
  </SafeAreaProvider>;
}
