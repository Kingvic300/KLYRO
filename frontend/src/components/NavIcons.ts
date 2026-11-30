import { createLucideIcon } from 'lucide-react'

/**
 * Custom icons for the core wallet actions: soft corners and rounded caps so
 * Home, Send and Receive read as a set next to the stock lucide icons.
 * Built with createLucideIcon, so they take the same props as any lucide icon.
 */

// House with an arched door.
export const HomeIcon = createLucideIcon('klyro-home', [
  ['path', { d: 'M4.5 9.8 11 4.4a1.6 1.6 0 0 1 2 0l6.5 5.4c.3.3.5.7.5 1.2v7.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5V11c0-.5.2-.9.5-1.2z', key: 'house' }],
  ['path', { d: 'M9.5 20v-4.5a2.5 2.5 0 0 1 5 0V20', key: 'door' }],
])

// Paper plane with soft tips: money going out.
export const SendIcon = createLucideIcon('klyro-send', [
  ['path', { d: 'M20.2 3.8 3.9 9.6a.8.8 0 0 0 0 1.5l6.6 2.4 2.4 6.6a.8.8 0 0 0 1.5 0z', key: 'plane' }],
  ['path', { d: 'm10.5 13.5 4.2-4.2', key: 'fold' }],
])

// QR code: the receive screen is your address and its QR.
export const ReceiveIcon = createLucideIcon('klyro-receive', [
  ['rect', { x: '3.5', y: '3.5', width: '6.5', height: '6.5', rx: '1.8', key: 'tl' }],
  ['rect', { x: '14', y: '3.5', width: '6.5', height: '6.5', rx: '1.8', key: 'tr' }],
  ['rect', { x: '3.5', y: '14', width: '6.5', height: '6.5', rx: '1.8', key: 'bl' }],
  ['path', { d: 'M6.75 6.75h.01M17.25 6.75h.01M6.75 17.25h.01', key: 'eyes' }],
  ['path', { d: 'M14 14h2.5v2.5M20.5 14v.01M14 20.5v.01M17.5 20.5h3v-3', key: 'data' }],
])
