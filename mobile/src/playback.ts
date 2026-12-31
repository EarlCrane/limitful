/** One player for the whole app, so a conversation carries on while other pages are looked at. */

import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useEffect, useRef, useState } from "react";
import type { Clip } from "./library";
import { renderAudio } from "./media";
import { type Talk, toMoment } from "./talks";

type Sound = Awaited<ReturnType<typeof renderAudio>>;
const discard = (sound?: Sound) => { try { if (sound?.exists) sound.delete(); } catch { /* the phone clears its cache itself */ } };
const RATES = [1, 1.5, 2, 0.75];

export type Playback = {
  /** What is playing or stopped partway, if anything. */
  talk: Talk | null;
  playing: boolean;
  /** Being read and decoded. */
  loading: boolean;
  /** Seconds into its audio, and how many there are. */
  at: number;
  duration: number;
  /** The time of day being heard. */
  moment: number;
  rate: number;
  error: string;
  start(talk: Talk, seconds: number): void;
  toggle(): void;
  seek(seconds: number): void;
  faster(): void;
  close(): void;
};

export function usePlayback(): Playback {
  const player = useAudioPlayer();
  const state = useAudioPlayerStatus(player);
  const [talk, setTalk] = useState<Talk | null>(null);
  const [index, setIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [target, setTarget] = useState(0); // where in the recording being loaded it will begin
  const [rate, setRate] = useState(1);
  const [error, setError] = useState("");
  const turn = useRef(0);
  const sound = useRef<Sound>(undefined);
  // The recording after this one, made ready early: a gap would let a locked phone put the app to sleep.
  const ahead = useRef<{ id: number; made: Promise<Sound> } | null>(null);

  const forget = () => { ahead.current?.made.then(discard, () => {}); ahead.current = null; };
  const ready = (clip: Clip) => {
    if (ahead.current?.id !== clip.id) { forget(); return renderAudio([clip.id], "play"); }
    const { made } = ahead.current;
    ahead.current = null;
    return made;
  };

  const load = async (next: Talk, which: number, seconds: number, play: boolean) => {
    const mine = ++turn.current;
    player.pause();
    setTalk(next); setIndex(which); setTarget(seconds); setLoading(true); setError("");
    try {
      await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: "doNotMix" });
      const made = await ready(next.clips[which]);
      if (mine !== turn.current) return discard(made);
      const old = sound.current;
      sound.current = made;
      player.replace({ uri: made.uri });
      player.setPlaybackRate(rate);
      player.setActiveForLockScreen(true, { title: next.title, artist: "Limitful" }, { showSeekForward: true, showSeekBackward: true });
      if (seconds > 0) await player.seekTo(seconds).catch(() => {});
      if (mine !== turn.current) return;
      if (old?.uri !== made.uri) discard(old);
      if (play) player.play();
      setLoading(false);
      const after = next.clips[which + 1];
      if (after) {
        const made = renderAudio([after.id], "play");
        made.catch(() => {});
        ahead.current = { id: after.id, made };
      }
    } catch (problem) {
      if (mine !== turn.current) return;
      setLoading(false);
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  };

  const before = talk ? talk.clips.slice(0, index).reduce((sum, clip) => sum + clip.duration, 0) / 1000 : 0;
  const inside = loading ? target : state.currentTime || 0;
  const duration = (talk?.audio ?? 0) / 1000;
  const at = Math.min(duration, before + inside);

  useEffect(() => {
    if (!state.didJustFinish || !talk || loading) return;
    if (index + 1 < talk.clips.length) load(talk, index + 1, 0, true);
  }, [state.didJustFinish]);
  useEffect(() => () => { turn.current++; discard(sound.current); forget(); }, []);

  const go = (next: Talk, seconds: number, play: boolean) => {
    const place = toMoment(next.clips, Math.max(0, Math.min(seconds, next.audio / 1000 - 0.05)));
    const same = talk?.clips[index]?.id === next.clips[place.index]?.id && !loading && !error;
    if (!same) return load(next, place.index, place.seconds, play);
    setTalk(next); setIndex(place.index);
    player.seekTo(place.seconds).then(() => { if (play) player.play(); }).catch((problem) => setError(String(problem)));
  };

  return {
    talk, playing: state.playing || (loading && !error), loading, at, duration, rate, error,
    moment: talk ? toMoment(talk.clips, at).ms : 0,
    start: (next, seconds) => { go(next, seconds, true); },
    toggle: () => {
      if (!talk) return;
      if (state.playing) player.pause();
      else if (error || at >= duration - 0.1) go(talk, error ? at : 0, true);
      else player.play();
    },
    seek: (seconds) => { if (talk) go(talk, seconds, state.playing); },
    faster: () => {
      const next = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
      setRate(next);
      player.setPlaybackRate(next);
    },
    close: () => {
      turn.current++;
      player.pause();
      player.clearLockScreenControls();
      discard(sound.current);
      sound.current = undefined;
      forget();
      setTalk(null); setLoading(false); setError("");
    },
  };
}
