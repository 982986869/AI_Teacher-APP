// src/screens/ResultsScreen.js
// The student's own "Progress" tab. All of the UI now lives in the shared <ResultsView>
// (src/screens/results/ResultsView.js) so the Admin "view any student's results" screen is
// pixel-for-pixel the same page — the two differ ONLY by their data source and header.
// Here the source is the signed-in student's own results; the header is the Progress header
// and re-tapping the Results tab scrolls to top.
import React, { useCallback } from 'react';
import { BackHandler } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { getResults, getAttemptDetail } from '../api/learningApi';
import { StudentScreenHeader } from '../theme/studentUI';
import ResultsView from './results/ResultsView';

// Results is a tab hidden from the dock and opened from Profile, so a tab navigator gives
// it no back button, and Android's back key would jump to Home (the first tab). Both go
// back to Profile, where the student came from.
const ResultsScreen = () => {
  const navigation = useNavigation();
  const goBack = useCallback(() => navigation.navigate('Profile'), [navigation]);
  useFocusEffect(useCallback(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { goBack(); return true; });
    return () => sub.remove();
  }, [goBack]));
  return (
    <ResultsView
      fetchResults={getResults}
      fetchAttemptSections={getAttemptDetail}
      enableTabScrollToTop
      header={<StudentScreenHeader tone="dark" title="Progress" subtitle="Tests, scores & study time" onBack={goBack} />}
    />
  );
};

export default ResultsScreen;
