import { registerRootComponent } from 'expo';

import { App } from './ui/App';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App)
// and sets up the environment for the dev-client build.
registerRootComponent(App);
