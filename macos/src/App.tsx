import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, NativeModules, useColorScheme, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ANNOTATION_INKS, MAX_PROMPT_SHARE_BYTES, pruneMissingRecentLessons, TEXT_SIZES, type HostApi, type Lesson, type LessonPackManifest,
  type PackDependencyIssue, type SearchResult, type StudyGoalSummary, type StudyPlan } from '@learnt/protocol';
import { connect, connectRestoredLibrary, type MacHostConnection, type RestoredLibraryLaunch } from './host';
import { EmbeddedClassroom, LessonView } from './LessonView';
import { HomeView } from './HomeView';
import { StudyPlanView, type RescheduleRefresh } from './StudyPlanView';
import { AssessmentView, type AssessmentTarget } from './AssessmentView';
import { syncPracticeInBackground } from './practiceStorage';
import { PracticeView } from './PracticeView';
import { QuestionBankView } from './QuestionBankView';
import { SearchView, type SearchReturn } from './SearchView';
import { CatalogView } from './CatalogView';
import { ConceptMapView } from './ConceptMapView';
import { palette } from './theme';
import { Settings } from './Settings';
import { OfflineLessons } from './OfflineLessons';
import { PACKAGED_LIBRARY, recentLessons } from './recentLessonStorage';
import { MAC_CLIENT, saveLocalLessonDrafts } from './useLessonDraft';
import { openHomeWindow } from './homeQuestionStorage';
import type { TranscriptAnchor } from '@learnt/protocol';
import { useMacAppearance } from './useMacAppearance';
import type { MacShortcut } from './appearance';

interface Props {
  /** From the launcher, via the app's initial properties (see AppDelegate.swift). */
  hostUrl?: string;
  windowId: string;
  /** Lesson to open first (`--lesson <id>`). */
  lessonId?: string;
  /** Why the launch file was refused (see AppDelegate.swift). */
  launchError?: string;
  personalBackupAvailable?: boolean;
  defaultPackagedLibrary?: boolean;
}

type Panel = 'home' | 'lesson' | 'bank' | 'search' | 'concepts' | 'plan' | 'assessment' | 'practice' | 'catalog';
type GoalConcept = { goalId: string; conceptId: string };
type ClassroomEvidence = { goalId: string; lessonId: string; attemptId: string };
type Navigation = { panel: Panel; goalConcept?: GoalConcept } | { panel: 'classroom-evidence'; classroomEvidence: ClassroomEvidence };

function InstalledPackRow({ pack, packageSequence, api, styles, onOpen }: {
  pack: LessonPackManifest; packageSequence: number; api: Pick<HostApi, 'installedPackDependencyIssues'>;
  styles: ReturnType<typeof makeStyles>; onOpen(activityId: string): Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string>();
  const [dependencies, setDependencies] = useState<{ issues: PackDependencyIssue[] } | { error: string }>();
  const pending = useRef(false);
  const { id: packId, version, requires } = pack;
  const hasTools = requires.length > 0;
  const issues = dependencies && 'issues' in dependencies ? dependencies.issues : [];

  useEffect(() => {
    if (!expanded || !hasTools) return;
    let active = true;
    api.installedPackDependencyIssues({ id: packId, version }).then(
      (result) => { if (active) setDependencies(result); },
      (err: Error) => { if (active) setDependencies({ error: err.message }); },
    );
    return () => { active = false; };
  }, [api, expanded, hasTools, packId, version, packageSequence]);

  async function openActivity(activityId: string) {
    if (pending.current) return;
    pending.current = true;
    setOpening(true);
    setError(undefined);
    try {
      await onOpen(activityId);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      pending.current = false;
      setOpening(false);
    }
  }

  return <View>
    <Pressable testID={`installed-pack-${pack.id}`} accessibilityRole="button" accessibilityState={{ expanded }}
      accessibilityLabel={`${pack.title}, version ${pack.version}, by ${pack.author}`}
      style={styles.lessonRow} onPress={() => {
        setDependencies(undefined);
        setError(undefined);
        setExpanded((value) => !value);
      }}>
      <Text style={styles.lessonTitle}>{pack.title}</Text>
      <Text style={styles.packVersion}>v{pack.version} · {pack.author}</Text>
    </Pressable>
    {expanded && <View testID={`installed-pack-preview-${pack.id}`}>
      <Text style={[styles.lessonRow, styles.packActivityRow, styles.packPreviewText]}>{pack.description}</Text>
      {hasTools && !dependencies && <Text style={styles.mutedPad}>Checking required tools…</Text>}
      {dependencies && 'error' in dependencies && <Text accessibilityRole="alert" style={styles.errorPad}>
        Could not check required tools. {dependencies.error}
      </Text>}
      {pack.activities.map(({ id, title, prompt }) => <View key={id} style={[styles.lessonRow, styles.packActivityRow]}>
        <Pressable testID={`installed-pack-activity-${pack.id}-${id}`} accessibilityRole="button"
          disabled={opening} onPress={() => openActivity(id)}>
          <Text style={styles.lessonTitle}>{title}</Text>
        </Pressable>
        <Text style={styles.packPreviewText}>{prompt}</Text>
        {issues.filter(({ activityIds }) => activityIds.includes(id)).map(({ capabilityId, reason }) => (
          <Text key={capabilityId} accessibilityRole="alert" style={styles.packToolIssue}>Tool unavailable. {reason}</Text>
        ))}
      </View>)}
      {error && <Text accessibilityRole="alert" style={styles.errorPad}>{error}</Text>}
    </View>}
  </View>;
}

export default function App({ hostUrl, windowId, lessonId, launchError, personalBackupAvailable = false, defaultPackagedLibrary = false }: Props) {
  const [settings, setSettings] = useState<'default' | 'models' | null>(null);
  const settingsOpen = settings !== null;
  const transcriptPositions = useRef(new WeakMap<MacHostConnection, Map<string, TranscriptAnchor | null>>());
  const [conn, setConn] = useState<MacHostConnection | null>(null);
  const activeConnection = useRef<MacHostConnection | null>(null);
  const originalConnection = useRef<MacHostConnection | null>(null);
  const [restoredTitle, setRestoredTitle] = useState<string | null>(null);
  const [reachability, setReachability] = useState<'checking' | 'online' | 'offline' | 'denied'>('checking');
  const [networkRetry, setNetworkRetry] = useState(0);
  const checkedConnection = useRef<MacHostConnection | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [packLibrary, setPackLibrary] = useState<{ packs: LessonPackManifest[]; sequence: number } | null>(null);
  const [packsError, setPacksError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(lessonId ?? null);
  /** The active sidebar destination. */
  const [navigation, setNavigation] = useState<Navigation>({
    panel: lessonId ? 'lesson' : 'home',
  });
  const { panel } = navigation;
  const goalConcept = 'goalConcept' in navigation ? navigation.goalConcept : undefined;
  const setPanel = (panel: Panel, goalConcept?: GoalConcept) => setNavigation({ panel, goalConcept });
  const [searchReturn, setSearchReturn] = useState<SearchReturn>();
  const openSearch = () => {
    if (panel !== 'search') setSearchReturn(undefined);
    setSettings(null);
    setPanel('search');
  };
  const practiceBack = useRef<'home' | 'lesson'>('lesson');
  const openPractice = () => {
    practiceBack.current = panel === 'home' || !selected ? 'home' : 'lesson';
    setSettings(null);
    setPanel('practice');
  };
  const [classroomShortcut, setClassroomShortcut] = useState<{ action: 'equation' | 'ask' | 'workspace'; id: number }>();
  const canSearch = !!conn && !settingsOpen && (panel === 'home' || panel === 'lesson' || panel === 'search');
  const canUseClassroomShortcuts = !!conn && !settingsOpen && panel === 'lesson' && !!selected;
  const openSettings = () => {
    if (panel === 'practice') setPanel(practiceBack.current);
    setSettings('default');
  };
  const onShortcut = (action: MacShortcut) => {
    if (action === 'settings') openSettings();
    else if (action === 'search') {
      if (canSearch) openSearch();
    } else if (canUseClassroomShortcuts) {
      setClassroomShortcut((previous) => ({ action, id: (previous?.id ?? 0) + 1 }));
    }
  };
  const { appearance, change, capture } = useMacAppearance(windowId, openSettings, onShortcut);
  const { shortcuts, ...deviceAppearance } = appearance;
  useEffect(() => {
    const { settings, search, equation, ask, workspace } = shortcuts;
    NativeModules.LearntLaunch.setShortcuts(windowId, {
      settings, ...(canSearch ? { search } : {}), ...(canUseClassroomShortcuts ? { equation, ask, workspace } : {}),
    });
    return () => NativeModules.LearntLaunch.setShortcuts(windowId, {});
  }, [windowId, shortcuts, canSearch, canUseClassroomShortcuts]);

  useEffect(() => openHomeWindow(windowId), [windowId]);

  const scheme = useColorScheme();
  const dark = appearance.theme === 'dark' || (appearance.theme === 'system' && scheme === 'dark');
  const colors = palette(dark, ANNOTATION_INKS[appearance.annotation][dark ? 'dark' : 'light']);
  const scale = TEXT_SIZES[appearance.textSize];
  const styles = makeStyles(colors, scale);

  const [assessmentTarget, setAssessmentTarget] = useState<AssessmentTarget | null>(null);
  const [selectedGoal, setSelectedGoal] = useState<string | null>(null);
  const [studyGoals, setStudyGoals] = useState<{ conn: MacHostConnection; goals: StudyGoalSummary[] }>();
  const [planView, setPlanView] = useState<{ conn: MacHostConnection; goalId: string | null; plan?: StudyPlan | null; error?: string }>();
  const [planRefresh, setPlanRefresh] = useState(0);
  // The cached plan can still be visible after leaving and reopening Study Plan.
  const [rescheduleRefresh, setRescheduleRefresh] = useState<RescheduleRefresh>();
  const planGoal = panel === 'home' ? null : selectedGoal;
  const visiblePlan = planView?.conn === conn && planView?.goalId === planGoal ? planView : undefined;
  const activeGoals = studyGoals?.conn === conn ? studyGoals.goals : [];
  const currentGoal = planGoal ?? visiblePlan?.plan?.id;

  const windowPositions = conn ? transcriptPositions.current.get(conn) ?? new Map<string, TranscriptAnchor | null>() : null;
  if (conn && windowPositions) transcriptPositions.current.set(conn, windowPositions);

  const [resumeNotebook, setResumeNotebook] = useState(false);
  const openLesson = (id: string, messageId?: string, notebook = false) => {
    setSearchReturn(undefined);
    setSelected(id);
    setPanel('lesson');
    setResumeNotebook(notebook);
    setSearchResult(messageId ? { location: { kind: 'message', lessonId: id, messageId } } : undefined);
    if (messageId) setJump((n) => n + 1);
    setSettings(null);
  };

  /** Where a search result landed: a message or diagram in the selected lesson, or a saved card. */
  type SourceResult = Pick<SearchResult, 'location' | 'preview'> & {
    connectionOrigin?: { lessonId: string; notebook: boolean; anchor: TranscriptAnchor; messageId?: string };
  };
  const [searchResult, setSearchResult] = useState<SourceResult>();
  const target = searchResult?.location;
  const connectionOrigin = searchResult?.connectionOrigin;
  /** Bumped per jump, so opening the same lesson again re-lands on the new target. */
  const [jump, setJump] = useState(0);

  const openResult = (result: Pick<SearchResult, 'location' | 'preview'>, search?: SearchReturn, origin?: GoalConcept) => {
    setSearchReturn(result.location.kind === 'notebook' || result.location.kind === 'question' ? search : undefined);
    setSearchResult(result);
    setResumeNotebook(false);
    setJump((n) => n + 1);
    if (result.location.kind === 'card') {
      setPanel('bank');
    } else {
      setSelected(result.location.lessonId);
      setPanel('lesson', origin);
    }
  };

  useEffect(() => {
    if (conn && panel === 'lesson' && selected && reachability === 'online') {
      void conn.api.saveReading(selected, { clientId: MAC_CLIENT, opened: true }).catch(() => {});
    }
  }, [conn, panel, selected, reachability]);

  useEffect(() => {
    if (launchError) return setFatal(launchError);
    connect(hostUrl, defaultPackagedLibrary).then((connection) => {
      originalConnection.current = connection;
      activeConnection.current = connection;
      setConn(connection);
      setReachability('online');
    }, (err: Error & { status?: number }) => {
      setFatal(err.message);
      if (err.status === 0 && defaultPackagedLibrary) setReachability('offline');
    });
  }, [hostUrl, launchError, defaultPackagedLibrary]);

  useEffect(() => {
    if (!conn?.recentLibrary) return;
    const { slot, fingerprint } = conn.recentLibrary;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController;
    const check = async () => {
      request = new AbortController();
      const timeout = setTimeout(() => request.abort(), 4000);
      try {
        const current = await conn.api.session(request.signal);
        if (!active) return;
        if (current.fingerprint === fingerprint) {
          if (checkedConnection.current !== conn) {
            await recentLessons.bind(slot, fingerprint).catch(() => {});
            await pruneMissingRecentLessons(recentLessons, slot, fingerprint, conn.api, request.signal).catch(() => {});
            if (!active) return;
            checkedConnection.current = conn;
          }
          setReachability('online');
        } else {
          checkedConnection.current = null;
          await recentLessons.bind(slot, undefined).catch(() => {});
          if (active) setReachability('denied');
        }
      } catch (error) {
        if (!active) return;
        const status = (error as { status?: number }).status;
        checkedConnection.current = null;
        if (status === 401 || status === 403) {
          await recentLessons.bind(slot, undefined).catch(() => {});
          if (active) setReachability('denied');
        } else if (status === 0 || status === 502 || status === 503 || status === 504) {
          setReachability((previous) => previous === 'denied' ? previous : 'offline');
        } else {
          setReachability('denied');
        }
      } finally {
        clearTimeout(timeout);
        if (active) timer = setTimeout(check, 3000);
      }
    };
    void check();
    return () => { active = false; request?.abort(); if (timer !== undefined) clearTimeout(timer); };
  }, [conn, selected, networkRetry]);

  const switchLibrary = (connection: MacHostConnection, title: string | null) => {
    activeConnection.current = connection;
    setLessons([]);
    setSelected(null);
    setSelectedGoal(null);
    setStudyGoals(undefined);
    setPlanView(undefined);
    setRescheduleRefresh(undefined);
    setPackLibrary(null);
    setListError(null);
    setPacksError(null);
    setAssessmentTarget(null);
    setSearchReturn(undefined);
    setSearchResult(undefined);
    setPanel('home');
    setRestoredTitle(title);
    setSettings(null);
    setReachability('online');
    setConn(connection);
  };

  const openRestored = async (directory: string, title: string) => {
    const native = NativeModules.LearntLaunch;
    const launch: RestoredLibraryLaunch = await native.startRestoredLibrary(directory, windowId);
    try {
      const connection = await connectRestoredLibrary(launch);
      await connection.api.session();
      await connection.activateClassroom();
      switchLibrary(connection, title);
    } catch (err) {
      await native.closeRestoredLibrary(windowId);
      throw err;
    }
  };

  const returnToOriginal = async () => {
    const original = originalConnection.current;
    if (!conn || !original) return;
    await saveLocalLessonDrafts(conn);
    await original.activateClassroom();
    switchLibrary(original, null);
    await NativeModules.LearntLaunch.closeRestoredLibrary(windowId);
  };

  const refreshLibrary = useCallback(() => {
    if (!conn) return;
    conn.api.lessons().then(
      (r) => {
        if (activeConnection.current !== conn) return;
        setLessons(r.lessons);
        setListError(null);
      },
      (err: Error) => { if (activeConnection.current === conn) setListError(err.message); },
    );
    conn.api.installedPackages().then(
      ({ packages, latestSequence }) => {
        if (activeConnection.current !== conn) return;
        const packs = packages.map(({ manifest }) => manifest).filter((manifest) => manifest.kind === 'lesson-pack');
        setPackLibrary((current) => current && current.sequence > latestSequence ? current : { packs, sequence: latestSequence });
        setPacksError(null);
      },
      (err: Error) => { if (activeConnection.current === conn) setPacksError(err.message); },
    );
  }, [conn]);

  const refresh = useCallback(() => {
    refreshLibrary();
    setPlanRefresh((previous) => previous + 1);
  }, [refreshLibrary]);

  // The library can change from another client; a cheap loopback poll keeps the list current.
  useEffect(() => {
    if (!conn) return;
    refreshLibrary();
    const t = setInterval(refreshLibrary, 5000);
    return () => clearInterval(t);
  }, [conn, refreshLibrary]);

  useEffect(() => {
    if (!conn || (panel !== 'plan' && panel !== 'home')) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      let delay = 5000;
      const library = conn.api.studyLibrary().then((data) => {
        if (active && activeConnection.current === conn) {
          setStudyGoals({ conn, goals: data.goals.filter((goal) => !goal.archivedAt) });
        }
        return data;
      });
      // An explicitly opened plan can still load if the goal list is unavailable.
      const librarySettled = library.catch(() => undefined);
      try {
        const plan = planGoal ? await conn.api.studyPlan(planGoal) : (await library).active;
        if (!active || activeConnection.current !== conn) return;
        setPlanView({ conn, goalId: planGoal, plan });
        if (plan?.research === 'working') delay = 1000;
      } catch (err) {
        if (!active || activeConnection.current !== conn) return;
        setPlanView((previous) => ({
          conn, goalId: planGoal,
          plan: previous?.conn === conn && previous.goalId === planGoal ? previous.plan : undefined,
          error: err instanceof Error ? err.message : 'Could not open the study plan.',
        }));
      } finally {
        await librarySettled;
        if (active && activeConnection.current === conn) timer = setTimeout(load, delay);
      }
    };
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [conn, panel, planGoal, planRefresh]);

  const viewingPractice = panel === 'practice';
  useEffect(() => {
    if (conn && !viewingPractice) return syncPracticeInBackground(conn.api);
  }, [conn, viewingPractice]);

  if (panel === 'practice') {
    return <View style={styles.root}>
      <PracticeView api={conn?.api} colors={colors} onClose={() => setPanel(practiceBack.current)} />
    </View>;
  }

  const offlineLaunch = !conn && defaultPackagedLibrary && !!fatal && (reachability === 'offline' || !!launchError);
  const offline = reachability === 'offline' || offlineLaunch;
  const recentScope = conn?.recentLibrary;
  if (offline && !settingsOpen && (recentScope || offlineLaunch)) {
    return <OfflineLessons key={recentScope?.slot ?? PACKAGED_LIBRARY} slot={recentScope?.slot ?? PACKAGED_LIBRARY}
      fingerprint={recentScope?.fingerprint} lessonId={selected} colors={colors} scale={scale}
      openLesson={(id) => { if (id) openLesson(id); else { setSelected(null); setPanel('home'); } }} openPractice={openPractice} openSettings={() => setSettings('default')}
      retry={conn ? () => setNetworkRetry((value) => value + 1) : undefined} />;
  }
  if ((fatal || reachability === 'denied') && !settingsOpen) {
    return (
      <View style={[styles.root, styles.center]}>
        <Text style={styles.heading}>learnt</Text>
        <Text style={styles.muted} testID="fatal">{fatal ?? 'This library connection has expired. Open learnt from its launcher again.'}</Text>
        <Pressable accessibilityRole="button" onPress={openPractice}><Text style={styles.link}>Offline practice</Text></Pressable>
        <Pressable accessibilityRole="button" onPress={() => setSettings('default')}><Text style={styles.link}>Settings</Text></Pressable>
      </View>
    );
  }
  if (!conn && !settingsOpen) {
    return (
      <View style={[styles.root, styles.center]}>
        <ActivityIndicator />
        <Text style={styles.muted}>Connecting to learnt…</Text>
        <Pressable accessibilityRole="button" onPress={openPractice}><Text style={styles.link}>Offline practice</Text></Pressable>
      </View>
    );
  }

  return (
    <View style={[styles.root, styles.row]}>
      <View style={styles.sidebar} accessibilityRole="list" accessibilityLabel="Lessons">
        <View style={styles.sidebarHead}>
          <Text style={styles.brand}>learnt</Text>
          <Pressable onPress={refresh} accessibilityRole="button" accessibilityLabel="Refresh library">
            <Text style={styles.link}>Refresh</Text>
          </Pressable>
        </View>
        <Pressable accessibilityRole="button" testID="open-home" onPress={() => { setSettings(null); setPanel('home'); }}
          accessibilityState={{ selected: panel === 'home' && !settingsOpen }}
          style={[styles.lessonRow, panel === 'home' && !settingsOpen && styles.lessonRowActive]}>
          <Text style={styles.lessonTitle}>Home</Text>
        </Pressable>
        <Pressable onPress={() => { setSettings(null); setSelectedGoal(null); setPanel('plan'); refresh(); }} accessibilityRole="button" testID="open-study-plan"
          style={[styles.lessonRow, panel === 'plan' && !settingsOpen && styles.lessonRowActive]}>
          <Text style={styles.lessonTitle}>Study plan</Text>
        </Pressable>
        <Pressable
          testID="open-search"
          accessibilityRole="button"
          accessibilityLabel="Search library"
          onPress={openSearch}
          style={[styles.lessonRow, panel === 'search' && styles.lessonRowActive]}>
          <Text style={styles.lessonTitle}>Search library</Text>
        </Pressable>
        {conn && <Pressable accessibilityRole="button" testID="open-catalog"
          onPress={() => { setSettings(null); setPanel('catalog'); }}
          accessibilityState={{ selected: panel === 'catalog' && !settingsOpen }}
          style={[styles.lessonRow, panel === 'catalog' && !settingsOpen && styles.lessonRowActive]}>
          <Text style={styles.lessonTitle}>Catalog</Text>
        </Pressable>}
        {conn && <Pressable accessibilityRole="button" testID="open-concept-map"
          accessibilityState={{ selected: panel === 'concepts' && !settingsOpen }}
          style={[styles.lessonRow, panel === 'concepts' && !settingsOpen && styles.lessonRowActive]}
          onPress={() => { setSettings(null); setPanel('concepts'); }}>
          <Text style={styles.lessonTitle}>Concept map</Text>
        </Pressable>}
        <Pressable
          testID="open-bank"
          accessibilityRole="button"
          accessibilityLabel="Question bank"
          onPress={() => {
            setSearchResult(undefined);
            setPanel('bank');
          }}
          style={[styles.lessonRow, panel === 'bank' && styles.lessonRowActive]}>
          <Text style={styles.lessonTitle}>Question bank</Text>
        </Pressable>
        <Pressable accessibilityRole="button" testID="open-assessments" onPress={() => {
          setAssessmentTarget(null); setSettings(null); setPanel('assessment');
        }} style={[styles.lessonRow, panel === 'assessment' && !settingsOpen && styles.lessonRowActive]}>
          <Text style={styles.lessonTitle}>Assessments</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={openPractice} style={styles.lessonRow}>
          <Text style={styles.lessonTitle}>Offline practice</Text>
        </Pressable>
        <Text style={styles.sectionLabel}>Lessons</Text>
        <ScrollView>
          {lessons.map((l) => (
            <Pressable
              key={l.id}
              testID={`lesson-${l.id}`}
              accessibilityRole="button"
              accessibilityLabel={l.title}
              onPress={() => openLesson(l.id)}
              style={[styles.lessonRow, !settingsOpen && panel === 'lesson' && selected === l.id && styles.lessonRowActive]}>
              <Text style={styles.lessonTitle} numberOfLines={2}>{l.title}</Text>
            </Pressable>
          ))}
          {lessons.length === 0 && !listError && <Text style={styles.mutedPad}>No lessons yet.</Text>}
          {listError && <Text style={styles.errorPad}>{listError}</Text>}
          <View accessibilityRole="list" accessibilityLabel="Installed lesson packs" style={styles.packList}>
            <Text accessibilityRole="header" style={styles.libraryHeading}>Installed lesson packs</Text>
            {conn && packLibrary?.packs.map((pack) => (
              <InstalledPackRow key={`${conn.hostUrl}/${pack.id}/${pack.version}`} pack={pack}
                packageSequence={packLibrary.sequence} api={conn.api} styles={styles}
                onOpen={async (activityId) => {
                  const { lessonId } = await conn.api.openPackActivity({ id: pack.id, version: pack.version, activityId });
                  if (activeConnection.current !== conn) return;
                  openLesson(lessonId);
                  refreshLibrary();
                }} />
            ))}
            {packLibrary?.packs.length === 0 && !packsError && <Text style={styles.mutedPad}>No lesson packs installed.</Text>}
            {packsError && <Text style={styles.errorPad}>{packsError}</Text>}
          </View>
        </ScrollView>
        <Pressable accessibilityRole="button" testID="toggle-settings" accessibilityState={{ selected: settingsOpen }}
          onPress={() => setSettings((section) => section ? null : 'default')} style={[styles.lessonRow, settingsOpen && styles.lessonRowActive]}>
          <Text style={styles.lessonTitle}>{settingsOpen && !conn ? 'Close Settings' : 'Settings'}</Text>
        </Pressable>
      </View>
      <View style={styles.main}>
        {restoredTitle && <View style={styles.libraryBanner}>
          <Text style={styles.libraryLabel}>Restored library · {restoredTitle}</Text>
          {!settingsOpen && <Pressable accessibilityRole="button" onPress={() => setSettings('default')}>
            <Text style={styles.link}>Library settings</Text>
          </Pressable>}
        </View>}
        {settingsOpen && <Settings key={`settings-${conn?.hostUrl ?? ''}`} initialSection={settings === 'models' ? 'models' : undefined} conn={conn} appearance={appearance} change={change} colors={colors}
          macShortcuts={shortcuts} captureShortcut={capture} windowId={windowId}
          choosePromptFile={() => NativeModules.LearntLaunch.choosePromptCollection(windowId, MAX_PROMPT_SHARE_BYTES)}
          backup={{ available: personalBackupAvailable, restoredTitle, onOpen: openRestored, onReturn: returnToOriginal,
            onReturnToLesson: panel === 'lesson' && selected ? () => setSettings(null) : undefined }}
          open={(id, message, goal) => {
            setSettings(null);
            if (goal) {
              setSelectedGoal(id);
              setPanel('plan');
            } else openLesson(id, message);
          }} />}
        {conn && reachability !== 'denied' && <View key={conn.hostUrl} style={[styles.main, settingsOpen && styles.hidden]}>
          {goalConcept && (
            <View style={styles.libraryBanner}>
              <Pressable accessibilityRole="button" testID="back-to-study-goal" onPress={() => {
                setSearchResult(undefined);
                setSelectedGoal(goalConcept.goalId);
                setPanel('plan');
              }}>
                <Text style={styles.link}>Back to study goal</Text>
              </Pressable>
            </View>
          )}
          {panel === 'lesson' && searchReturn && (target?.kind === 'notebook' || target?.kind === 'question') && target.lessonId === selected && (
            <View style={styles.libraryBanner}>
              <Pressable accessibilityRole="button" testID="back-to-search" onPress={() => {
                setSearchResult(undefined);
                setPanel('search');
              }}>
                <Text style={styles.link}>Back to search results</Text>
              </Pressable>
            </View>
          )}
          {panel === 'home' ? (
            <HomeView conn={conn} windowId={windowId} colors={colors} scale={scale} plan={visiblePlan?.plan} planError={visiblePlan?.error} revision={planRefresh} visible={!settingsOpen}
              onOpen={(id) => { openLesson(id); refresh(); }}
              onSaved={refresh}
              onPlan={(id) => { setSelectedGoal(id); setPanel('plan'); refresh(); }} />
          ) : panel === 'plan' ? (
          <>
            {activeGoals.some((goal) => goal.id !== currentGoal) && <View style={styles.goalPicker}>
              <Text style={styles.libraryLabel}>Study goals</Text>
              <ScrollView horizontal style={styles.goalOptions} contentContainerStyle={styles.goalOptionsContent}>
                {activeGoals.map((goal) => (
                  <Pressable key={goal.id} testID={`study-goal-${goal.id}`} accessibilityRole="button"
                    accessibilityState={{ selected: goal.id === currentGoal }}
                    style={[styles.lessonRow, goal.id === currentGoal && styles.lessonRowActive]}
                    onPress={() => { if (goal.id !== currentGoal) setSelectedGoal(goal.id); }}>
                    <Text style={styles.lessonTitle}>{goal.title}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>}
            {visiblePlan?.error && <>
              <Text style={styles.errorPad} accessibilityRole="alert">{visiblePlan.error}</Text>
              <Pressable onPress={refresh} accessibilityRole="button"><Text style={styles.link}>Retry loading study plan</Text></Pressable>
            </>}
            {visiblePlan?.plan !== undefined
              ? <StudyPlanView key={visiblePlan.plan?.id} conn={conn} plan={visiblePlan.plan} refresh={refresh} colors={colors} scale={scale}
                rescheduleRefresh={rescheduleRefresh}
                onRescheduleRefresh={(state) => { if (activeConnection.current === conn) setRescheduleRefresh(state); }}
                visible={!settingsOpen} onSettings={() => setSettings('models')} onOpen={(id) => { openLesson(id); refresh(); }}
                onOpenConcept={(goalId, conceptId) => setPanel('concepts', { goalId, conceptId })}
                onImport={(id) => {
                  if (activeConnection.current !== conn) return;
                  setSelectedGoal((current) => current === planGoal ? id : current);
                  refresh();
                }}
                onAssessment={(target) => { setAssessmentTarget(target); setPanel('assessment'); }}
                onClassroomAttempt={(goalId, lessonId, attemptId) => {
                  setNavigation({ panel: 'classroom-evidence', classroomEvidence: { goalId, lessonId, attemptId } });
                }} />
              : !visiblePlan && <Text style={styles.muted}>Opening your study plan…</Text>}
          </>
        ) : navigation.panel === 'classroom-evidence' ? (
          <>
            <View style={styles.libraryBanner}>
              <Pressable accessibilityRole="button" testID="back-to-study-goal" onPress={() => {
                setSelectedGoal(navigation.classroomEvidence.goalId);
                setPanel('plan');
              }}>
                <Text style={styles.link}>Back to study goal</Text>
              </Pressable>
            </View>
            <EmbeddedClassroom style={styles.main} deviceAppearance={deviceAppearance}
              request={{ mode: 'canvas', id: 0, draft: '', windowId, hostUrl: conn.hostUrl,
                lessonId: navigation.classroomEvidence.lessonId, attemptId: navigation.classroomEvidence.attemptId }} />
          </>
        ) : panel === 'assessment' ? (
          <AssessmentView key={assessmentTarget?.attemptId ?? assessmentTarget?.runId ?? 'library'} conn={conn} target={assessmentTarget} onOpenLesson={openLesson} />
        ) : panel === 'catalog' ? (
          <CatalogView api={conn.api} colors={colors} scale={scale} windowId={windowId}
            onLibraryChange={refreshLibrary} onOpenLesson={(id) => { if (activeConnection.current === conn) openLesson(id); }}
            savePrompts={(filename, json) => NativeModules.LearntLaunch.savePromptCollection(windowId, filename, json)} />
        ) : panel === 'search' ? (
          <SearchView
            conn={conn}
            initialResults={searchReturn}
            onOpen={openResult}
            onAsked={(id) => {
              openLesson(id);
              refresh();
            }}
          />
        ) : panel === 'concepts' ? (
          <ConceptMapView key={goalConcept?.conceptId} conn={conn} colors={colors} scale={scale}
            initialConceptId={goalConcept?.conceptId} onOpen={(location) => openResult({ location }, undefined, goalConcept)} />
        ) : panel === 'bank' ? (
          <QuestionBankView
            key={target?.kind === 'card' ? `card-${jump}` : 'bank'}
            conn={conn}
            cardId={target?.kind === 'card' ? target.cardId : undefined}
            onOpenLesson={openLesson}
          />
        ) : selected ? (
          <LessonView
            key={target && target.kind !== 'card' && target.lessonId === selected ? `${selected}-${jump}` : selected}
            conn={conn}
            lessonId={selected}
            windowId={windowId}
            positions={windowPositions!}
            colors={colors}
            scale={scale}
            appearance={deviceAppearance}
            shortcut={classroomShortcut}
            settingsOpen={settingsOpen}
            onOpen={openLesson}
            onStudy={(goalId) => { if (goalId) setSelectedGoal(goalId); setPanel('plan'); refresh(); }}
            onConnectionSource={(location, notebook, messageId) => {
              const anchor = windowPositions?.get(selected) ?? { messageId: null, offset: 0, atEnd: true };
              const source: SourceResult = { location, connectionOrigin: { lessonId: selected, notebook, anchor, messageId } };
              openResult(source);
            }}
            connectionReturn={connectionOrigin && target?.lessonId === selected ? {
              anchor: connectionOrigin.lessonId === selected ? connectionOrigin.anchor : undefined,
              reply: !!connectionOrigin.messageId,
              onBack: () => openLesson(connectionOrigin.lessonId, connectionOrigin.messageId, connectionOrigin.notebook),
            } : undefined}
            initialNotebook={resumeNotebook}
            target={target && target.kind !== 'card' && target.lessonId === selected ? target : undefined}
            diagramPreview={target?.kind === 'object' && target.lessonId === selected ? searchResult?.preview : undefined}
          />
        ) : (
          <View style={styles.center}>
            <Text style={styles.muted}>Choose a lesson.</Text>
          </View>
        )}
        </View>}
      </View>
    </View>
  );
}

function makeStyles(colors: typeof import('./theme').colors, scale: number) { return StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  row: { flexDirection: 'row' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 24 },
  heading: { fontSize: 22 * scale, fontWeight: '600', color: colors.text },
  muted: { color: colors.secondary, fontSize: 13 * scale, textAlign: 'center' },
  mutedPad: { color: colors.tertiary, fontSize: 12 * scale, padding: 12 },
  errorPad: { color: colors.errorText, fontSize: 12 * scale, padding: 12 },
  sidebar: { width: 240, backgroundColor: colors.sidebar, borderRightWidth: 1, borderRightColor: colors.hairline },
  sidebarHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 12 },
  brand: { fontSize: 15 * scale, fontWeight: '700', color: colors.text },
  link: { fontSize: 12 * scale, color: colors.secondary },
  lessonRow: { marginHorizontal: 8, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 6 },
  lessonRowActive: { backgroundColor: colors.active },
  lessonTitle: { fontSize: 13 * scale, color: colors.text },
  sectionLabel: { fontSize: 11, color: colors.tertiary, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 4 },
  packList: { marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.hairline },
  libraryHeading: { marginHorizontal: 14, color: colors.secondary, fontSize: 12, fontWeight: '600' },
  libraryBanner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12,
    paddingHorizontal: 14, paddingVertical: 10, backgroundColor: colors.sidebar, borderBottomWidth: 1, borderBottomColor: colors.hairline },
  libraryLabel: { color: colors.text, fontWeight: '600', fontSize: 13 * scale, flexShrink: 1 },
  goalPicker: { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 6, gap: 4, borderBottomWidth: 1, borderBottomColor: colors.hairline },
  goalOptions: { flexGrow: 0 },
  goalOptionsContent: { alignItems: 'center' },
  packVersion: { marginTop: 3, color: colors.secondary, fontSize: 11 },
  packActivityRow: { paddingLeft: 24 },
  packPreviewText: { color: colors.secondary, fontSize: 12 * scale },
  packToolIssue: { marginTop: 4, color: colors.errorText, fontSize: 12 * scale },
  main: { flex: 1 },
  hidden: { display: 'none' },
}); }
