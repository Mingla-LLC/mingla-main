/** #4931 — the held-tap store bound to this app. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { createHeldTapStore } from './heldTap';

export const heldTaps = createHeldTapStore(AsyncStorage);
