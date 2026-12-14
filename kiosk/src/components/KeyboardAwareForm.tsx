import { useCallback, useEffect, useRef, useState, type ComponentRef, type PropsWithChildren } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

/** Space kept above the field being typed in, so its label stays visible too. */
const LABEL_SPACE = 30;
const BOTTOM_SPACE = 12;

function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (event) => {
      if (__DEV__) console.log(`[KB] keyboard opened, height ${Math.round(event.endCoordinates.height)}`);
      setVisible(true);
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      if (__DEV__) console.log('[KB] keyboard closed');
      setVisible(false);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return visible;
}

interface KeyboardAwareFormProps {
  /** Background behind the card. */
  backgroundStyle?: StyleProp<ViewStyle>;
  /** The card's look. Put its inner padding in contentStyle so it scrolls with the form. */
  cardStyle?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  onTouchStart?: () => void;
}

/**
 * A centred card that stays above the on-screen keyboard, scrolls to the field being
 * typed in. Enter closes the keyboard (see submitBehavior on the fields).
 */
export default function KeyboardAwareForm({
  backgroundStyle,
  cardStyle,
  contentStyle,
  onTouchStart,
  children,
}: PropsWithChildren<KeyboardAwareFormProps>) {
  const keyboardVisible = useKeyboardVisible();
  const cardRef = useRef<ComponentRef<typeof View>>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollOffsetRef = useRef(0);

  const revealFocusedField = useCallback(() => {
    const field = TextInput.State.currentlyFocusedInput();
    const card = cardRef.current;
    if (!field || !card) return;
    card.measureInWindow((_cardX, cardTop, _cardWidth, cardHeight) => {
      field.measureInWindow((_x, fieldTop, _width, fieldHeight) => {
        const fullyVisible =
          fieldTop - LABEL_SPACE >= cardTop &&
          fieldTop + fieldHeight + BOTTOM_SPACE <= cardTop + cardHeight;
        if (fullyVisible) return;
        const target = scrollOffsetRef.current + fieldTop - LABEL_SPACE - cardTop;
        scrollRef.current?.scrollTo({ y: Math.max(0, target), animated: true });
      });
    });
  }, []);

  // The card shrinks once the keyboard is up; wait for that before measuring.
  useEffect(() => {
    if (!keyboardVisible) return;
    const timer = setTimeout(revealFocusedField, 150);
    return () => clearTimeout(timer);
  }, [keyboardVisible, revealFocusedField]);

  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.flex, backgroundStyle]}>
      <View
        style={[styles.area, keyboardVisible && styles.areaWhileTyping]}
        onTouchStart={onTouchStart}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={() => Keyboard.dismiss()} accessible={false} />
        <View ref={cardRef} collapsable={false} style={[styles.card, cardStyle]}>
          <ScrollView
            ref={scrollRef}
            style={styles.scroll}
            contentContainerStyle={contentStyle}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            scrollEventThrottle={16}
            onScroll={(event) => {
              scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
            }}
            onLayout={() => {
              if (keyboardVisible) revealFocusedField();
            }}
          >
            {children}
          </ScrollView>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  area: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  // Leave as much room as possible for the form while the keyboard is up.
  areaWhileTyping: { padding: 8 },
  card: { width: '100%', maxHeight: '100%', flexShrink: 1, overflow: 'hidden' },
  scroll: { flexGrow: 0, flexShrink: 1 },
});
