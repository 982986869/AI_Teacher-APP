import React, { createContext, useContext, useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { saveToken, getToken, saveUser, getUser, savePermissions, getPermissions, clearAll } from '../utils/storage';
import { setUnauthorizedHandler, setProfileIncompleteHandler, setContentLockedHandler } from '../api/axiosInstance';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { deriveScope } from '../utils/personalization';
import { fetchMe, updateProfileApi, changePasswordApi, uploadProfilePhoto } from '../api/authApi';
import { getContentClasses } from '../api/resourcesApi';
import { disconnectSupportSocket } from '../realtime/supportSocket';
import { reportError } from '../utils/errorLog';
import ParentPinModal from '../components/ParentPinModal';

// STU-018: onboarding is remembered per account, and survives logout. The old global
// key is honoured once (handed to whoever is signed in) so existing users don't repeat it.
// On a new phone the account's saved survey answers (learningPrefs) say it was done.
const LEGACY_ONBOARDED = '@ailernova_onboarded';
const onboardedKey = (id) => `${LEGACY_ONBOARDED}:${id}`;
async function readOnboarded(u) {
  const id = u && u.id;
  if (!id) return false;
  if (u.learningPrefs && Array.isArray(u.learningPrefs.goals)) return true;
  if ((await AsyncStorage.getItem(onboardedKey(id))) === 'true') return true;
  if ((await AsyncStorage.getItem(LEGACY_ONBOARDED)) !== 'true') return false;
  await AsyncStorage.setItem(onboardedKey(id), 'true');
  await AsyncStorage.removeItem(LEGACY_ONBOARDED);
  return true;
}

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser]                 = useState(null);
  const [token, setToken]               = useState(null);
  // What this account may do in the admin portal, straight from the server's role map
  // (server/src/services/admin/permissions.js) — never re-derived here, so regranting a
  // role never needs an app release. Persisted so a cold start gates admin-only UI
  // before /me answers; otherwise the Support tab flickers in on every launch.
  const [permissions, setPermissions]   = useState([]);
  // Set when the paywall is hit — from a locked entry point the app knows about, or
  // from a 403 LOCKED the interceptor caught. One flag rather than a per-screen modal
  // so the sheet can never appear twice on top of itself.
  const [locked, setLocked]             = useState(false);
  const [loading, setLoading]           = useState(true);
  const [hasOnboarded, setHasOnboarded] = useState(false);
  // true only for the session where the user actually logged in via the login screen.
  // A storage-restore on reload leaves this false, so post-login steps are skipped.
  const [justLoggedIn, setJustLoggedIn] = useState(false);
  // App-wide selected class. This mirrors the user's SAVED class (scope.className) —
  // it is not a free class switcher. Starts null and is set from scope once the user
  // loads, so we never default anyone to Class 11.
  const [selectedClass, setSelClass]    = useState(null);
  // Classes that currently have content, fetched from the backend (which reads the DB).
  // null = not loaded yet. This replaces the old hardcoded READY map, so adding content
  // to the DB automatically makes a class "ready" — no code change needed.
  const [readyClasses, setReadyClasses] = useState(null);
  // Which view a STUDENT account is currently using: 'student' | 'parent' | null.
  // The same login can flip between the student app and the parent dashboard — null
  // means "not chosen yet this login", which routes to the Student/Parent chooser.
  // Persisted so a reload keeps the chosen view; cleared on logout.
  const [activeView, setActiveViewState] = useState(null);
  // Monotonic "user write" counter. Any authoritative setUser (login / updateProfile)
  // bumps it; an in-flight best-effort fetchMe only applies its result if nothing newer
  // has landed since — so a slow /me can never revert a role the user just changed
  // (e.g. reverting a fresh 'parent' back to the stale 'student' row).
  const userOp = useRef(0);
  // STU-021: open PIN prompt ({ mode: 'set' | 'verify' }) for a switch to the Parent view.
  const [pinGate, setPinGate] = useState(null);

  useEffect(() => {
    (async () => {
      try {
        const [storedToken, storedUser, storedPerms, storedClass, storedView] = await Promise.all([
          getToken(),
          getUser(),
          getPermissions(),
          AsyncStorage.getItem('@ailernova_class'),
          AsyncStorage.getItem('@ailernova_active_view'),
        ]);
        // STU-021: never restore 'parent' silently — a restart lands on the chooser,
        // and picking Parent there asks for the PIN again.
        if (storedView === 'student') setActiveViewState(storedView);
        if (storedToken && storedUser) {
          setToken(storedToken);
          setUser(storedUser);
          setPermissions(storedPerms || []);
          // Best-effort refresh — but never clobber a newer authoritative write.
          const myOp = userOp.current;
          fetchMe().then((d) => {
            if (d && d.user && userOp.current === myOp) {
              setUser(d.user); saveUser(d.user);
              setPermissions(d.permissions || []); savePermissions(d.permissions || []);
            }
          }).catch(() => {});
        }
        setHasOnboarded(storedToken && storedUser ? await readOnboarded(storedUser) : false); // STU-018
        if (storedClass) setSelClass(storedClass);
      } catch (_) {
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const setSelectedClass = useCallback(async (cls) => {
    setSelClass(cls);
    try { await AsyncStorage.setItem('@ailernova_class', cls); }
    catch (e) { reportError('context/AuthContext.js:setSelectedClass', e, { cls }); }
  }, []);

  // Flip a student between the student app and the parent dashboard (same login).
  // Pass null to send them back to the chooser. Persisted so a reload keeps the view.
  const commitView = useCallback(async (view) => {
    const v = view === 'student' || view === 'parent' ? view : null;
    setActiveViewState(v);
    try {
      if (v) await AsyncStorage.setItem('@ailernova_active_view', v);
      else await AsyncStorage.removeItem('@ailernova_active_view');
    } catch (e) { reportError('context/AuthContext.js:setActiveView', e, { view: v }); }
  }, []);

  // STU-021: the one gate for every entry point (Profile's "Switch to Parent view" and
  // the post-login chooser). 'parent' only lands after the PIN modal succeeds; set a
  // PIN first if the account has none. Going back to student needs no PIN.
  const hasParentPin = !!(user && user.hasParentPin);
  const setActiveView = useCallback(async (view) => {
    if (view === 'parent') { setPinGate({ mode: hasParentPin ? 'verify' : 'set' }); return; }
    await commitView(view);
  }, [hasParentPin, commitView]);

  const onPinSuccess = useCallback(async () => {
    setPinGate(null);
    setUser((u) => {
      if (!u || u.hasParentPin) return u;
      const next = { ...u, hasParentPin: true };
      saveUser(next);
      return next;
    });
    await commitView('parent');
  }, [commitView]);

  // `permissions` rides along on the login/register response (see auth.controller). Taking
  // it here rather than waiting for the next /me is what lets an agent who just logged in
  // see the Support tab on this launch instead of the next one.
  const signIn = useCallback(async ({ token: t, user: u, permissions: p }) => {
    userOp.current += 1; // authoritative write — invalidate any in-flight fetchMe
    await Promise.all([saveToken(t), saveUser(u), savePermissions(p || [])]);
    // STU-018: re-read the flag for THIS account (a different user may have logged in).
    // Before setToken so the navigator never renders with the previous account's flag.
    setHasOnboarded(await readOnboarded(u).catch(() => false));
    setToken(t);
    setUser(u);
    setPermissions(p || []);
    setJustLoggedIn(true);
    // Fresh login → clear any remembered view so the Student/Parent chooser shows.
    setActiveViewState(null);
    try { await AsyncStorage.removeItem('@ailernova_active_view'); }
    catch (e) { reportError('context/AuthContext.js:signIn', e); }
  }, []);

  const userId = user && user.id;
  const completeOnboarding = useCallback(async () => {
    if (userId) await AsyncStorage.setItem(onboardedKey(userId), 'true'); // STU-018: per account
    setHasOnboarded(true);
  }, [userId]);

  // Complete-profile / migration: persist grade/board/stream/language/school/accountType.
  const updateProfile = useCallback(async (patch) => {
    const data = await updateProfileApi(patch);
    if (data && data.user) { userOp.current += 1; setUser(data.user); await saveUser(data.user); }
    return data;
  }, []);

  // Upload/change the profile photo — used right after signup (if a photo was
  // picked) and later from the Profile screen's "change photo".
  const updatePhoto = useCallback(async (file) => {
    const data = await uploadProfilePhoto(file);
    if (data && data.user) { userOp.current += 1; setUser(data.user); await saveUser(data.user); }
    return data;
  }, []);

  // STU-064: the server ends every sign-in but this one, so the new token has to be kept.
  const changePassword = useCallback((passwords) => changePasswordApi({
    ...passwords,
    onToken: async (t) => { await saveToken(t); setToken(t); },
  }), []);

  // Derived scope (role, class, stream, subjects) — single source of truth for the UI.
  const scope = useMemo(() => deriveScope(user), [user]);

  // Mirrors the admin console's can(). '*' is how super_admin is stored, so it must be
  // honoured here or the most privileged account would see the least. Client-side gating
  // is presentation only — every admin route checks the same permission server-side.
  const can = useCallback(
    (p) => permissions.includes('*') || permissions.includes(p),
    [permissions],
  );

  // Load (and refresh on login) the set of classes that have content in the DB.
  useEffect(() => {
    if (!token) return;
    getContentClasses()
      .then((list) => { if (Array.isArray(list)) setReadyClasses(new Set(list)); })
      .catch(() => {});
  }, [token]);

  // Is a class ready to show content? Backend-driven; while it's still loading we stay
  // optimistic (show content, which has its own loaders) rather than flashing "coming soon".
  const isClassReady = useCallback(
    (cls) => (!cls ? false : (readyClasses ? readyClasses.has(cls) : true)),
    [readyClasses],
  );

  // Seed the browsing class from the student's own class, but only when nothing
  // has chosen one yet. This used to assign unconditionally on every scope
  // change, which is why a picked class never survived: any profile refresh —
  // and the boot fetchMe() is one — snapped it straight back. The functional
  // form is what makes it a seed, deferring to the class restored from storage
  // above and to anything the student picks later.
  useEffect(() => {
    if (!scope.className) return;
    // A student is locked to their own class, so their saved class is not a seed
    // for this — it IS this, on every refresh. Assigning rather than deferring is
    // deliberate: it also corrects a class left in storage from when the picker
    // was open to everyone, which would otherwise keep a Class 8 child's app
    // labelled "Class 11" until they cleared app data. The server ignores a
    // student's ?class= regardless, so the stale value only ever misled the UI.
    if (!scope.tester) { setSelClass(scope.className); return; }
    // Testers roam. For them the stored/picked class still wins, which is the
    // whole point of the allowlist — one login, every class.
    setSelClass((cur) => cur || scope.className);
  }, [scope.className, scope.tester]);

  // Clearing storage and state is not enough to end a session: the support socket is a
  // module-level singleton whose identity — including whether it sits in the server's
  // `staff:queue` room — was fixed at handshake and cannot be revoked from the server
  // side. Left open, a signed-out support agent's phone keeps receiving every new ticket
  // and every private call note for whoever signs in on that device next. Closing it here
  // (and on the 401 below) is the only thing that leaves that room.
  const signOut = useCallback(async () => {
    disconnectSupportSocket();
    await clearAll();
    // STU-018: the per-account onboarding flag is deliberately kept across logout.
    await AsyncStorage.removeItem('@ailernova_active_view');
    // The browsing class is now persisted and no longer re-seeded on every scope
    // change, so without this the next account signing in on this device would
    // inherit the previous student's class until they picked another.
    await AsyncStorage.removeItem('@ailernova_class');
    setSelClass(null);
    setToken(null);
    setUser(null);
    setPermissions([]);
    setHasOnboarded(false);
    setJustLoggedIn(false);
    setActiveViewState(null);
    setPinGate(null);
  }, []);

  // Let the axios layer clear the session on a 401 (expired/invalid token).
  // Keeps onboarding so a quick re-login lands straight back on Home.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      // Same reasoning as signOut: an expired/revoked token stops working over HTTP the
      // moment it is refused, but the already-authenticated socket keeps its rooms.
      disconnectSupportSocket();
      clearAll();
      setToken(null);
      setUser(null);
      setPermissions([]);
      setJustLoggedIn(false);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  // On a PROFILE_INCOMPLETE from any content API, re-fetch the user so scope updates
  // (scope.complete → false) and AppNavigator routes into CompleteProfile.
  useEffect(() => {
    setProfileIncompleteHandler(() => {
      const myOp = userOp.current;
      fetchMe().then((d) => {
        if (d && d.user && userOp.current === myOp) {
          setUser(d.user); saveUser(d.user);
          setPermissions(d.permissions || []); savePermissions(d.permissions || []);
        }
      }).catch(() => {});
    });
    return () => setProfileIncompleteHandler(null);
  }, []);

  // Any 403 LOCKED, from anywhere, raises the unlock sheet.
  useEffect(() => {
    setContentLockedHandler(() => setLocked(true));
    return () => setContentLockedHandler(null);
  }, []);

  return (
    <AuthContext.Provider value={{
      user, token, loading,
      isAuthenticated: !!token,
      hasOnboarded,
      justLoggedIn,
      selectedClass, setSelectedClass,
      scope,                       // { role, classNum, className, stream, board, language, subjects, complete }
      // Paywall. `isLocked` is what screens branch on; showLock() is how they raise the
      // sheet instead of navigating into content the server would refuse anyway.
      isLocked: scope.accessLevel !== 'full',
      lockVisible: locked,
      showLock: () => setLocked(true),
      hideLock: () => setLocked(false),
      permissions, can,            // admin-portal RBAC, straight from the server's role map
      readyClasses, isClassReady,  // backend-driven "which classes have content" gate
      activeView, setActiveView,   // student's chosen view: 'student' | 'parent' | null (chooser)
      updateProfile, updatePhoto, changePassword,
      signIn, signOut, completeOnboarding,
    }}>
      {children}
      <ParentPinModal
        visible={!!pinGate}
        mode={pinGate ? pinGate.mode : 'verify'}
        onSuccess={onPinSuccess}
        onCancel={() => setPinGate(null)}
      />
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
};

export default AuthContext;