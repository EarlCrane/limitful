/** The calendar, over the Lifelog: which days have something on them, and how much. */

import Feather from "@expo/vector-icons/Feather";
import { useMemo, useRef, useState } from "react";
import { Animated, FlatList, Modal, PanResponder, Platform, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, type Colours, gold, green, IconButton, paper, ui } from "./brand";
import { dayName, displayDay, monthGrid, span } from "./dates";
import type { Day } from "./useLibrary";

const month = (ms: number, by: number) => new Date(new Date(ms).getFullYear(), new Date(ms).getMonth() + by, 1).getTime();
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => new Date(2026, 1, 1 + i).toLocaleDateString([], { weekday: "short" }));
export const conversations = (n: number) => `${n} conversation${n === 1 ? "" : "s"}`;

let opened = 0;
const ios = Platform.OS === "ios";
// A modal takes any touch nobody asks for, and then the sheet is not asked about its moves. The parts of
// the sheet ask for themselves. Were the sheet to do it for them, Android would not scroll the list.
const claim = { onStartShouldSetResponder: () => !ios };

export function Days({ colours: c, days, current, today, choose, close, visible }: {
  colours: Colours; days: Day[]; current: number; today: number; visible: boolean; choose(day: number): void; close(): void;
}) {
  // An iPhone has a sheet of its own, which can be swiped away. Android's is drawn and moved here.
  return <Modal visible={visible} animationType="slide" onRequestClose={close} backdropColor={c.bg}
    {...(ios ? { presentationStyle: "pageSheet", allowSwipeDismissal: true } : { transparent: true })}>
    <Sheet {...{ c, days, current, today, choose, close }} />
  </Modal>;
}

function Sheet({ c, days, current, today, choose, close }: { c: Colours; days: Day[]; current: number; today: number; choose(day: number): void; close(): void }) {
  const insets = useSafeAreaInsets();
  const [shown, show] = useState(() => month(current, 0));
  const found = useMemo(() => new Map(days.map((day) => [day.day, day])), [days]);
  const most = Math.max(...days.map((day) => day.length), 1);
  const next = month(shown, 1), first = days.at(-1)?.day ?? today;
  const listed = days.filter((day) => day.day >= shown && day.day < next);
  const sameYear = new Date(shown).getFullYear() === new Date(today).getFullYear();

  const [pad] = useState(() => opened++ % 2 ? 900 : 12);
  const scrolled = useRef(0), began = useRef(0), latest = useRef(close), list = useRef<FlatList<Day>>(null);
  // Android's list takes a drag for itself before the sheet can. So a touch at the top of the list first
  // holds the list still, and lets go of it once the finger turns out to go up.
  const hold = (still: boolean) => { list.current?.setNativeProps({ scrollEnabled: !still }); };
  latest.current = close;
  const [down] = useState(() => new Animated.Value(0));
  const [pan] = useState(() => {
    const back = () => Animated.spring(down, { toValue: 0, bounciness: 0, useNativeDriver: true }).start();
    return PanResponder.create({
      // Pulling down moves the sheet only from the top of the list. Further down, it scrolls the list.
      onMoveShouldSetPanResponderCapture: (_, { dx, dy }) => { if (dy < 0) hold(false); console.log("SWIPE move", scrolled.current, dx, dy); return scrolled.current <= 0 && dy > 4 && dy > Math.abs(dx); },
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, { dy }) => down.setValue(Math.max(0, dy)),
      onPanResponderRelease: (_, { dy, vy }) => { console.log("SWIPE release", dy, vy); if (dy > 120 || (dy > 0 && vy > 0.5)) latest.current(); else back(); },
      onPanResponderGrant: () => console.log("SWIPE grant"),
      onPanResponderTerminate: () => { console.log("SWIPE terminated"); back(); },
    });
  });

  return <View style={{ flex: 1, paddingTop: ios ? 0 : insets.top + 6, backgroundColor: ios ? c.bg : "#0c1511aa" }}>
    {!ios && <Pressable accessibilityLabel="Close the calendar" onPress={close} style={{ height: 24 }} />}
    <Animated.View onTouchStart={(e) => { hold(!ios && scrolled.current <= 0); console.log("SWIPE touch", e.nativeEvent.pageX, e.nativeEvent.pageY); }} onTouchMove={(e) => console.log("SWIPE touch moves", e.nativeEvent.pageY)}
      onTouchEnd={() => { hold(false); console.log("SWIPE touch ends"); }} onTouchCancel={() => { hold(false); console.log("SWIPE touch cancelled"); }} accessibilityViewIsModal {...(ios ? {} : pan.panHandlers)}
      style={{ flex: 1, backgroundColor: c.bg, borderTopLeftRadius: 28, borderTopRightRadius: 28, transform: [{ translateY: down }] }}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={close} hitSlop={12} style={[ui.center, { paddingTop: 10, paddingBottom: 8 }]}>
        <View style={{ width: 40, height: 5, borderRadius: 3, backgroundColor: c.off }} />
      </Pressable>
      <FlatList ref={list} onScroll={(event) => { scrolled.current = event.nativeEvent.contentOffset.y; }} scrollEventThrottle={16}
        onScrollBeginDrag={(event) => { began.current = event.nativeEvent.contentOffset.y; console.log("SWIPE list begins", began.current); }} onScrollEndDrag={(e) => { console.log("SWIPE list ends", e.nativeEvent.contentOffset.y); if (!ios && began.current <= 0 && e.nativeEvent.contentOffset.y <= 0) close(); }}
                onContentSizeChange={(_, h) => console.log("SWIPE content", h)} onLayout={(e) => console.log("SWIPE list", e.nativeEvent.layout.height)} data={listed} keyExtractor={(day) => String(day.day)} contentContainerStyle={[ui.page, { paddingBottom: pad, flexGrow: 1 }]}
        ListFooterComponent={<View {...claim} style={{ flex: 1 }} />} ListFooterComponentStyle={{ flexGrow: 1 }}
        ListHeaderComponent={<View {...claim} style={{ borderBottomWidth: 1, borderBottomColor: c.line, paddingBottom: 14 }}>
          <View style={[ui.between, { paddingHorizontal: 20, paddingVertical: 4, marginBottom: 12 }]}>
            <Text accessibilityRole="header" style={[ui.title, { fontSize: 32, color: c.ink, flexShrink: 1 }]}>
              {new Date(shown).toLocaleDateString([], { month: "long", year: sameYear ? undefined : "numeric" })}
            </Text>
            <View style={[ui.row, { gap: 8 }]}>
              <IconButton icon="chevron-left" label="Earlier month" color={c.ink} fill={c.wash} disabled={shown <= first} onPress={() => show(month(shown, -1))} />
              <IconButton icon="chevron-right" label="Later month" color={c.ink} fill={c.wash} disabled={next > today} onPress={() => show(next)} />
            </View>
          </View>
          <View style={{ paddingHorizontal: 16, gap: 4 }}>
            <View style={{ flexDirection: "row", marginBottom: 4 }}>
              {WEEKDAYS.map((name) => <Text key={name} maxFontSizeMultiplier={1.2} style={{ flex: 1, textAlign: "center", fontFamily: "Medium", fontSize: 13, lineHeight: 16, color: c.muted }}>{name}</Text>)}
            </View>
            {monthGrid(shown).map((row, i) => <View key={i} style={{ flexDirection: "row" }}>
              {row.map((ms, j) => {
                if (ms === null) return <View key={j} style={{ flex: 1 }} />;
                const day = found.get(ms), on = ms === current;
                return <View key={j} style={{ flex: 1, alignItems: "center" }}>
                  <Pressable accessibilityRole="button" disabled={ms > today || (!day && ms !== today)} accessibilityState={{ selected: on, disabled: ms > today || (!day && ms !== today) }}
                    accessibilityLabel={displayDay(ms) + (day ? `, ${conversations(day.talks)}` : "")} onPress={() => choose(ms)}
                    style={[ui.center, { width: 44, height: 48, borderRadius: 14, gap: 5, backgroundColor: on ? green : "transparent" }]}>
                    <Text maxFontSizeMultiplier={1.2} style={{ fontFamily: on ? "Semi" : "Medium", fontSize: 17, lineHeight: 22, color: on ? paper : ms > today ? c.off : c.ink }}>{new Date(ms).getDate()}</Text>
                    <View style={{ height: 4, borderRadius: 2, width: day ? 6 + 18 * Math.sqrt(day.length / most) : 4, backgroundColor: day ? on ? gold : c.accent : "transparent" }} />
                  </Pressable>
                </View>;
              })}
            </View>)}
          </View>
          <Text style={[ui.tiny, { color: c.muted, paddingHorizontal: 20, paddingTop: 12 }]}>
            {listed.length ? "A longer line means more was said that day." : "Nothing recorded this month."}
          </Text>
        </View>}
        renderItem={({ item, index }) => <Pressable accessibilityRole="button" onPress={() => choose(item.day)} style={({ pressed }) => [ui.row, { marginHorizontal: 20, paddingVertical: 13,
          borderBottomColor: c.line, borderBottomWidth: index < listed.length - 1 ? 1 : 0, opacity: pressed ? 0.6 : 1 }]}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[ui.label, { color: c.ink }]}>{dayName(item.day, today)}</Text>
            <Text style={[ui.small, { lineHeight: 20, color: c.muted }]}>{conversations(item.talks)}</Text>
          </View>
          <Text style={[ui.small, { lineHeight: 20, color: c.muted }]}>{span(item.length)}</Text>
          <Feather name="chevron-right" size={19} color={c.accent} />
        </Pressable>} />
      <View {...claim} style={[ui.page, { paddingHorizontal: 20, paddingTop: 8, paddingBottom: insets.bottom + 12 }]}>
        <Button look="quiet" label="Back to today" colours={c} onPress={() => choose(today)} />
      </View>
    </Animated.View>
  </View>;
}
