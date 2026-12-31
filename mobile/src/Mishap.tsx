import { Component, type ReactNode } from "react";
import { Text, View } from "react-native";

import { Button, forest, light, paper, ui } from "./brand";

/** A screen that fails says so and can be opened again, instead of the app closing. */
export class Mishap extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return <View style={{ flex: 1, backgroundColor: forest, justifyContent: "center", padding: 28, gap: 18 }}>
      <Text style={[ui.title, { color: paper }]}>Something went wrong</Text>
      <Text style={[ui.copy, { color: paper }]}>Your recordings are still saved on this phone.</Text>
      <Text selectable style={[ui.small, { color: paper }]}>{this.state.error.message}</Text>
      <Button look="gold" label="Try again" colours={light} onPress={() => this.setState({ error: null })} />
    </View>;
  }
}
