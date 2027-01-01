// The phone app's screens, drawn by react-native-web. Everything they import from react-native comes through here.
export * from "react-native-web";
import { AccessibilityInfo as Access, Platform as Web, StyleSheet as Sheet } from "react-native-web";
import { createElement, forwardRef } from "react";
import { FlatList as List, ScrollView as Scroll, TextInput as Input } from "react-native-web";

// Asked which phone this is, say an iPhone: that picks the fonts and spacing an iPhone shows.
export const Platform = { ...Web, OS: "ios", select: (from: any) => from.ios ?? from.default };
export const StyleSheet = Sheet;
// On the web it always answers that there is a screen reader.
export const AccessibilityInfo = { ...Access, isScreenReaderEnabled: async () => false };
export const Alert = {
  alert(title: string, _text?: string, buttons?: { style?: string; onPress?(): void }[]) {
    console.log("alert:", title, _text);
    buttons?.find((b) => b.style !== "cancel")?.onPress?.();
  },
};
const bare = { showsVerticalScrollIndicator: false };
export const FlatList = forwardRef((props: any, ref) => createElement(List, { initialNumToRender: 30, ...props, ...bare, ref }));
export const ScrollView = forwardRef((props: any, ref) => createElement(Scroll, { ...props, ...bare, ref }));
export const TextInput = forwardRef((props: any, ref) => createElement(Input, { ...props, ref, style: [props.style, { outlineStyle: "none" }] }));
