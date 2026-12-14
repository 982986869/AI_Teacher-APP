// In-app PDF viewer (STU-023). An Android WebView can't render a PDF, and handing it
// to Chrome showed a blank tab / first-run setup on many phones. The server ships a
// pdf.js page (server/public/vendor/pdfjs/viewer.html) that draws the PDF itself.
import React from 'react';
import { Modal, View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { API_BASE_URL } from '../constants/config';
import { COLORS } from '../theme/designSystem';

// url: a (signed) /pdfs/... link, absolute or relative. null = closed.
export default function PdfViewerModal({ url, onClose }) {
  const path = url ? String(url).replace(/^https?:\/\/[^/]+/i, '') : '';
  const src = `${API_BASE_URL}/vendor/pdfjs/viewer.html?file=${encodeURIComponent(path)}`;
  return (
    <Modal visible={!!url} animationType="slide" onRequestClose={onClose}>
      <SafeAreaProvider>
        <SafeAreaView style={s.root} edges={['top', 'bottom']}>
          <View style={s.bar}>
            <Text style={s.title}>Question paper</Text>
            <TouchableOpacity onPress={onClose} hitSlop={12} accessibilityLabel="Close PDF">
              <Text style={s.close}>✕</Text>
            </TouchableOpacity>
          </View>
          {!!url && (
            <WebView source={{ uri: src }} style={{ flex: 1 }} javaScriptEnabled setBuiltInZoomControls setDisplayZoomControls={false} />
          )}
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.background },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12 },
  title: { color: COLORS.textPrimary, fontSize: 16, fontWeight: '700' },
  close: { color: COLORS.textPrimary, fontSize: 20, paddingHorizontal: 6 },
});
