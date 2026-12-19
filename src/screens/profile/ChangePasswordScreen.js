// src/screens/profile/ChangePasswordScreen.js
// STU-064: current password, new password, confirm. Opened from Profile > Account, only
// for accounts that have a password (user.hasPassword; Google and phone accounts do not).
// The server ends every other sign-in; onSave stores the fresh token that keeps this one.
import React, { useEffect, useRef, useState } from 'react';
import {
  View, StyleSheet, ScrollView, Pressable, TextInput, Alert, BackHandler, Keyboard,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Eye, EyeOff } from 'lucide-react-native';

import StatusBar from '../../components/FocusStatusBar';
import { useKeyboardInset } from '../../theme/layout';
import { P, PAD, TRACK } from './theme';
import { T, ScreenHeader, StickyFooter } from './ui';

const MIN_PASSWORD = 8; // the server's rule too

function PasswordField({ label, value, onChangeText, autoComplete }) {
  const [show, setShow] = useState(false);
  const Icon = show ? EyeOff : Eye;
  return (
    <View style={{ gap: 6 }}>
      <T w="semi" s={13} c={P.inkSoft} style={{ letterSpacing: TRACK, textTransform: 'uppercase' }}>{label}</T>
      <View style={s.input}>
        <TextInput
          value={value}
          onChangeText={onChangeText}
          secureTextEntry={!show}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete={autoComplete}
          accessibilityLabel={label}
          style={s.inputText}
        />
        <Pressable
          onPress={() => setShow(!show)}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={`${show ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
        >
          <Icon size={20} color={P.inkSoft} strokeWidth={2} />
        </Pressable>
      </View>
    </View>
  );
}

export default function ChangePasswordScreen({ onBack, onSave, onLogout }) {
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  const [current, setCurrent] = useState('');
  const [next, setNext]       = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError]     = useState('');
  const [busy, setBusy]       = useState(false);

  // While saving, leaving is blocked: the new token has to land before anything else runs.
  const leaveRef = useRef(null);
  leaveRef.current = () => { if (!busy) onBack(); };
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { leaveRef.current(); return true; });
    return () => sub.remove();
  }, []);

  const edit = (set) => (v) => { set(v); setError(''); };

  const save = async () => {
    Keyboard.dismiss(); // the message line sits behind the footer while the keyboard is up
    if (next.length < MIN_PASSWORD) { setError(`New password must be at least ${MIN_PASSWORD} characters.`); return; }
    if (next === current) { setError('New password must be different from the current one.'); return; }
    if (next !== confirm) { setError('The two new passwords do not match.'); return; }
    setBusy(true);
    try {
      await onSave({ currentPassword: current, newPassword: next });
      Alert.alert('Password changed', 'Other devices have been signed out.');
      onBack();
    } catch (e) {
      const d = e?.response?.data;
      setError(d?.error || d?.message || 'Please check your connection and try again.');
      setBusy(false);
    }
  };

  const forgot = () => Alert.alert(
    'Forgot your password?',
    'Log out, then tap "Forgot Password?" on the login screen. We will email you a code to set a new one.',
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Log out', style: 'destructive', onPress: onLogout }],
  );

  return (
    <View style={s.safe}>
      <StatusBar barStyle="dark-content" backgroundColor={P.page} />
      <View style={{ paddingTop: insets.top }} />
      <ScreenHeader
        title="Change Password"
        subtitle="Your other devices will be signed out."
        onBack={() => leaveRef.current()}
      />
      <View style={{ flex: 1, paddingBottom: keyboard.inset }} onLayout={keyboard.onLayout}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={s.form} keyboardShouldPersistTaps="handled">
          <PasswordField label="Current password" value={current} onChangeText={edit(setCurrent)} autoComplete="current-password" />
          <Pressable onPress={forgot} disabled={busy} hitSlop={8} accessibilityRole="button" style={{ alignSelf: 'flex-start' }}>
            <T w="semi" s={14} style={{ textDecorationLine: 'underline' }}>Forgot your current password?</T>
          </Pressable>
          <PasswordField label="New password" value={next} onChangeText={edit(setNext)} autoComplete="new-password" />
          <PasswordField label="Confirm new password" value={confirm} onChangeText={edit(setConfirm)} autoComplete="new-password" />
          <T w={error ? 'semi' : 'reg'} s={13} c={error ? P.danger : P.inkSoft} accessibilityLiveRegion="polite">
            {error || `At least ${MIN_PASSWORD} characters.`}
          </T>
        </ScrollView>
        <StickyFooter
          label="Change Password"
          onPress={save}
          busy={busy}
          disabled={!current || !next || !confirm}
          bottomInset={insets.bottom}
        />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: P.page },
  form: { paddingHorizontal: PAD, paddingTop: 20, paddingBottom: 28, gap: 16 },
  input: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    height: 52, borderRadius: 14, paddingHorizontal: 16, backgroundColor: P.fieldBg,
  },
  inputText: { flex: 1, padding: 0, fontFamily: 'Inter_400Regular', fontSize: 15, color: P.ink },
});
