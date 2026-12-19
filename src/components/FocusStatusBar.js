// Drop-in for React Native's <StatusBar>, for screens that live inside a navigator.
//
// STU-042: React Native merges every MOUNTED StatusBar and the last one mounted wins.
// Tabs stay mounted when you leave them, so a dark screen kept white clock/battery icons
// on the white screens after it. This one only counts while its screen is focused.
import React, { useContext, useEffect, useState } from 'react';
import { StatusBar } from 'react-native';
import { NavigationContext } from '@react-navigation/native';

export default function FocusStatusBar(props) {
  const navigation = useContext(NavigationContext); // undefined outside a navigator (splash)
  const [focused, setFocused] = useState(() => (navigation ? navigation.isFocused() : true));
  useEffect(() => {
    if (!navigation) return undefined;
    setFocused(navigation.isFocused());
    const offFocus = navigation.addListener('focus', () => setFocused(true));
    const offBlur = navigation.addListener('blur', () => setFocused(false));
    return () => { offFocus(); offBlur(); };
  }, [navigation]);
  return focused ? <StatusBar {...props} /> : null;
}
