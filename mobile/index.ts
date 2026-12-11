import { registerRootComponent } from 'expo';

import App from './App';
import './src/service';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
// Loading the service starts the syncing, not a screen: iOS can start the app in the background with no screen at all.

registerRootComponent(App);
