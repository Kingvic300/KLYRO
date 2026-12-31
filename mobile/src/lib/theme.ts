/** Colours, fonts and corner sizes: the web app's (frontend/src/index.css), light and dark. */
import { useColorScheme } from 'react-native'

const light = { dark: false, ink: '#f4f2ee', panel: '#fdfcfa', raise: '#ece8e1', line: 'rgba(28,22,16,0.09)', strong: 'rgba(28,22,16,0.18)', fg: '#17130f', dim: '#5f584f', faint: '#6f685e', accent: '#ff5b2e', accentInk: '#b5340c', onAccent: '#1a0b05', mint: '#077050', warn: '#9a4707', bad: '#bc2020', scrim: 'rgba(23,19,15,0.45)' }
const dark: typeof light = { dark: true, ink: '#121110', panel: '#1a1816', raise: '#24211e', line: 'rgba(255,255,255,0.07)', strong: 'rgba(255,255,255,0.15)', fg: '#f6f3ee', dim: '#bab3a8', faint: '#a39c91', accent: '#ff6a3d', accentInk: '#ff7a52', onAccent: '#170a05', mint: '#34e0a1', warn: '#ffb547', bad: '#ff6b6b', scrim: 'rgba(0,0,0,0.6)' }
export type Theme = typeof light
export const useTheme = (): Theme => (useColorScheme() === 'dark' ? dark : light)

export const FONT = { display: 'Sora_600SemiBold', displayBold: 'Sora_700Bold', text: 'AtkinsonHyperlegibleNext_400Regular', medium: 'AtkinsonHyperlegibleNext_500Medium', bold: 'AtkinsonHyperlegibleNext_600SemiBold' }
export const R = { card: 28, box: 20, field: 16 }
