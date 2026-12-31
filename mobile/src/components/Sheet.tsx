/** A panel that comes up from the bottom. Dragging isn't needed: tapping outside or Back closes it, when it may close. */
import type { ReactNode } from 'react'
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { X } from 'lucide-react-native'
import { useTheme } from '@/lib/theme'
import { IconButton, Txt } from './ui'

export function Sheet({ open, title, onClose, children, footer, scroll = true }: { open: boolean; title: string; onClose?: () => void; children: ReactNode; footer?: ReactNode; scroll?: boolean }) {
  const t = useTheme()
  const pad = useSafeAreaInsets()
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={() => onClose?.()} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable accessibilityLabel="Close" onPress={onClose} disabled={!onClose} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: t.scrim }} />
        <View accessibilityViewIsModal style={{ maxHeight: '92%', flexShrink: 1, backgroundColor: t.panel, borderTopLeftRadius: 28, borderTopRightRadius: 28, overflow: 'hidden' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 22, paddingRight: 14, paddingTop: 14, paddingBottom: 8, minHeight: 62 }}>
            <Txt size="h2" accessibilityRole="header" style={{ flex: 1 }}>
              {title}
            </Txt>
            {onClose ? <IconButton icon={X} label="Close" onPress={onClose} /> : null}
          </View>
          {scroll ? (
            <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 6, paddingBottom: footer ? 16 : pad.bottom + 24, gap: 14 }}>
              {children}
            </ScrollView>
          ) : (
            children
          )}
          {footer ? <View style={{ paddingHorizontal: 22, paddingTop: 12, paddingBottom: Math.max(pad.bottom, 18), gap: 10 }}>{footer}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}
