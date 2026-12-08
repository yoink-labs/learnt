import React, { useEffect, useRef, useState } from 'react';
import { AppState, NativeEventEmitter, NativeModules, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { STUDY_CLOCK_LABEL, StudyClock, studyDuration, studyTargetLabel, type HostApi, type StudyClockView } from '@learnt/protocol';
type ThemeColors = typeof import('./theme').colors;

export function useStudyTimer(api: HostApi, lessonId: string, ready: boolean, windowId?: string) {
  const timer = useRef<StudyClock | null>(null);
  const [view, setView] = useState<StudyClockView | null>(null);

  useEffect(() => {
    if (!ready) return;
    const clock = new StudyClock(api, lessonId, windowId === undefined && AppState.currentState === 'active', setView);
    timer.current = clock;
    let live = true;
    let receivedFocusEvent = false;
    const native = NativeModules.LearntLaunch;
    const subscription = windowId === undefined
      ? AppState.addEventListener('change', (state) => clock.focus(state === 'active'))
      : new NativeEventEmitter(native).addListener('LearntWindowFocus', (event: { windowId: string; focused: boolean }) => {
        if (event.windowId !== windowId) return;
        receivedFocusEvent = true;
        clock.focus(event.focused);
      });
    if (windowId !== undefined) {
      // The window may already be key when this lesson opens. Prefer any event received during the lookup.
      void native.isWindowFocused(windowId).then((focused: boolean) => {
        if (live && !receivedFocusEvent) clock.focus(focused);
      }, () => {});
    }
    return () => {
      live = false;
      subscription.remove();
      timer.current = null;
      clock.close();
    };
  }, [api, lessonId, ready, windowId]);

  return { timer, view, activity: () => timer.current?.activity() };
}

export function StudyTimer({ timer, view, colors, scale }: ReturnType<typeof useStudyTimer> & {
  colors: ThemeColors;
  scale: number;
}) {
  const styles = makeStyles(colors, scale);
  const [edit, setEdit] = useState<{ minutes: string; revision: number } | null>(null);
  const time = view?.time;
  const disabled = !time || view?.busy || view?.status === 'disconnected';
  const valid = edit && /^\d{1,7}$/.test(edit.minutes) && Number(edit.minutes) <= 1_000_000;
  return (
    <View style={styles.panel}>
      <View style={styles.row}>
        <Text accessibilityLabel={time ? `${studyDuration(time.activeMs)} minutes and seconds of active study` : 'Opening study timer'}
          style={styles.readout}>{time ? studyDuration(time.activeMs) : '–:––'}</Text>
        <Text style={styles.meta}>{STUDY_CLOCK_LABEL[view?.status ?? 'loading']}</Text>
        <Pressable accessibilityRole="button" disabled={disabled || time?.tracking === false} onPress={() => timer.current?.pauseOrResume()}>
          <Text style={[styles.link, disabled && styles.disabled]}>{time?.manualPaused ? 'Resume timer' : 'Pause timer'}</Text>
        </Pressable>
        {!edit && <Pressable accessibilityRole="button" disabled={disabled} onPress={() => {
          if (time) setEdit({ minutes: String(Math.round(time.activeMs / 60_000)), revision: time.revision });
        }}>
          <Text style={[styles.link, disabled && styles.disabled]}>Correct minutes</Text>
        </Pressable>}
      </View>
      {time?.targetProgress && <View style={styles.row}>
        {[studyTargetLabel(time.targetProgress.daily, 'Daily'), studyTargetLabel(time.targetProgress.weekly, 'Weekly')].map((label) =>
          label && <Text key={label} style={styles.meta}>{label}</Text>)}
      </View>}
      {edit && <View style={styles.row}>
        <Text style={styles.meta}>Recorded minutes</Text>
        <TextInput accessibilityLabel="Recorded minutes" style={styles.input} value={edit.minutes}
          onChangeText={(minutes) => setEdit({ ...edit, minutes })} />
        <Pressable accessibilityRole="button" disabled={disabled || !valid} onPress={() => {
          void timer.current?.correct(Number(edit.minutes), edit.revision).then((saved) => { if (saved) setEdit(null); });
        }}>
          <Text style={[styles.link, (disabled || !valid) && styles.disabled]}>Save minutes</Text>
        </Pressable>
        <Pressable accessibilityRole="button" disabled={view?.busy} onPress={() => setEdit(null)}>
          <Text style={styles.link}>Cancel</Text>
        </Pressable>
      </View>}
      {view?.error && <Text style={styles.error} accessibilityRole="alert">{view.error}</Text>}
    </View>
  );
}

const makeStyles = (colors: ThemeColors, scale: number) => StyleSheet.create({
  panel: { paddingHorizontal: 14, paddingVertical: 7, gap: 6, borderBottomWidth: 1, borderBottomColor: colors.hairline },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 },
  readout: { color: colors.text, fontWeight: '600', fontSize: 13 * scale, fontVariant: ['tabular-nums'] },
  meta: { color: colors.secondary, fontSize: 12 * scale },
  link: { color: colors.tutorInk, fontSize: 12 * scale },
  disabled: { opacity: 0.5 },
  input: { color: colors.text, borderColor: colors.border, borderWidth: 1, borderRadius: 4, width: 75, padding: 4 },
  error: { color: colors.errorText, fontSize: 12 * scale },
});
