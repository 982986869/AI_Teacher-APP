// STU-021: 4-digit parent PIN prompt that gates a student's switch to the Parent view.
// mode 'set'    → enter + confirm a new PIN (first use), then onSuccess().
// mode 'verify' → enter the existing PIN, then onSuccess().
// Rendered once by AuthProvider; see requestParentView there.
import React, { useEffect, useState } from 'react';
import { Modal, View, Text, TextInput, TouchableOpacity, ActivityIndicator, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { COLORS } from '../theme/designSystem';
import { setParentPinApi, verifyParentPinApi } from '../api/authApi';

const isPin = (s) => /^\d{4}$/.test(s);

export default function ParentPinModal({ visible, mode: initialMode, onSuccess, onCancel }) {
  const [mode, setMode] = useState(initialMode);
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Fresh state every time the modal opens.
  useEffect(() => {
    if (visible) { setMode(initialMode); setPin(''); setConfirm(''); setError(''); setBusy(false); }
  }, [visible, initialMode]);

  const setting = mode === 'set';
  const ready = isPin(pin) && (!setting || isPin(confirm));

  async function submit() {
    if (!ready || busy) return;
    if (setting && pin !== confirm) { setError('PINs do not match'); return; }
    setBusy(true); setError('');
    try {
      if (setting) await setParentPinApi(pin);
      else await verifyParentPinApi(pin);
      onSuccess();
    } catch (e) {
      const status = e?.response?.status;
      if (setting && status === 409) {
        // A PIN already exists (stale local user) — ask for it instead.
        setMode('verify'); setPin(''); setConfirm('');
        setError('A parent PIN is already set. Enter it to continue.');
      } else {
        setError(e?.response?.data?.message || (status === 401 ? 'Incorrect PIN' : 'Something went wrong. Try again.'));
        setPin(''); setConfirm('');
      }
    } finally {
      setBusy(false);
    }
  }

  const input = (value, onChange, placeholder, autoFocus) => (
    <TextInput
      style={st.input}
      value={value}
      onChangeText={(t) => { onChange(t.replace(/\D/g, '').slice(0, 4)); setError(''); }}
      placeholder={placeholder}
      placeholderTextColor={COLORS.textMuted}
      keyboardType="number-pad"
      secureTextEntry
      maxLength={4}
      autoFocus={autoFocus}
      onSubmitEditing={submit}
      accessibilityLabel={placeholder}
    />
  );

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <SafeAreaView style={st.backdrop}>
        <View style={st.card}>
          <Text style={st.title}>{setting ? 'Set a parent PIN' : 'Enter parent PIN'}</Text>
          <Text style={st.sub}>
            {setting
              ? 'Choose a 4-digit PIN. It will be needed every time this account opens the Parent view.'
              : 'Enter the 4-digit parent PIN to open the Parent view.'}
          </Text>
          {input(pin, setPin, setting ? 'New PIN' : 'PIN', true)}
          {setting ? input(confirm, setConfirm, 'Confirm PIN', false) : null}
          {error ? <Text style={st.error}>{error}</Text> : null}
          <View style={st.row}>
            <TouchableOpacity style={[st.btn, st.cancel]} onPress={onCancel} disabled={busy}>
              <Text style={st.cancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[st.btn, st.ok, !ready && st.disabled]} onPress={submit} disabled={!ready || busy}>
              {busy ? <ActivityIndicator color={COLORS.textPrimary} /> : <Text style={st.okText}>{setting ? 'Save' : 'Unlock'}</Text>}
            </TouchableOpacity>
          </View>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const st = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 24 },
  card: { backgroundColor: COLORS.card, borderRadius: 16, padding: 20 },
  title: { fontSize: 18, fontWeight: '700', color: COLORS.textPrimary },
  sub: { fontSize: 14, color: COLORS.textSecondary, marginTop: 6, marginBottom: 14 },
  input: {
    borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface, borderRadius: 12,
    paddingVertical: 12, fontSize: 22, letterSpacing: 12, textAlign: 'center', color: COLORS.textPrimary, marginBottom: 10,
  },
  error: { color: COLORS.error, fontSize: 13, marginBottom: 6 },
  row: { flexDirection: 'row', gap: 10, marginTop: 6 },
  btn: { flex: 1, borderRadius: 12, paddingVertical: 13, alignItems: 'center' },
  cancel: { backgroundColor: COLORS.surface },
  cancelText: { color: COLORS.textPrimary, fontWeight: '600' },
  ok: { backgroundColor: COLORS.primary },
  okText: { color: COLORS.textPrimary, fontWeight: '700' },
  disabled: { opacity: 0.5 },
});
