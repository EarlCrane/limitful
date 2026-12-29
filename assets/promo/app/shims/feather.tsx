// The Feather icons, from the same font file the app ships.
import glyphs from "@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/Feather.json";
import { Text } from "react-native";

export default function Feather({ name, size = 24, color, style }: any) {
  return <Text style={[{ fontFamily: "Feather", fontSize: size, lineHeight: size, color }, style]}>
    {String.fromCodePoint((glyphs as any)[name])}
  </Text>;
}
Feather.font = {};
