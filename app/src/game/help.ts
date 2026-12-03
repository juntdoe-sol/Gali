/** Opening "How to play" from any screen. The web build tells itself with an event; the phone app has none, so it uses this store (ui/Lobby.tsx GlobalHosts). */
import { Platform } from 'react-native';
import { create } from 'zustand';

export const useHelp = create<{ open: boolean }>(() => ({ open: false }));
export function openHelp() {
  if (Platform.OS === 'web') window.dispatchEvent(new CustomEvent('gali:help'));
  else useHelp.setState({ open: true });
}
