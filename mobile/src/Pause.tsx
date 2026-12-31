/** Pause and Resume, for a dark panel. It stands alone, so it can sit wherever the pendant's controls do. */

import { Text, View } from "react-native";

import { Button, pale, paper, ui, type Colours } from "./brand";
import type { Status } from "./engine";
import { setPaused } from "./service";
import { pausedLine } from "./words";

export function Pause({ status, now, colours }: { status: Status; now: number; colours: Colours }) {
  const { pausedMs, changing, pauseProblem } = status;
  const paused = pausedMs !== null;
  const about = changing === "pausing" ? "Still recording until the pendant confirms."
    : changing ? "Waking the pendant."
    : paused ? `${pausedLine(pausedMs, now)}. The pendant is not recording. Holding its button for two seconds also starts it again.`
    : null;
  return <View style={{ gap: 8 }}>
    {about ? <Text style={[ui.small, { color: pale }]}>{about}</Text> : null}
    {pauseProblem ? <Text accessibilityRole="alert" style={[ui.small, { color: paper }]}>{pauseProblem}</Text> : null}
    <Button quiet={!paused} yellow={paused} icon={paused ? "play" : "pause"} colours={colours} disabled={!!changing}
      label={changing === "pausing" ? "Pausing…" : changing ? "Resuming…" : paused ? "Resume recording" : "Pause recording"}
      onPress={() => { setPaused(!paused).catch(() => {}); }} />
  </View>;
}
