// react-native-svg, as the browser's own SVG.
import { createElement } from "react";
import { StyleSheet } from "react-native";

const as = (tag: string) => ({ rotation, scale, accessible, style, ...props }: any) =>
  createElement(tag, { ...props, transform: props.transform ?? (`${rotation ? `rotate(${rotation})` : ""}${scale ? `scale(${scale})` : ""}` || undefined), style: StyleSheet.flatten(style) });
export const Circle = as("circle"), G = as("g"), Path = as("path"), Rect = as("rect");
export default as("svg");
