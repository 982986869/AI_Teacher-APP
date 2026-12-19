 
import axios from 'axios';
import { API_BASE_URL } from '../constants/config';
import { getToken } from '../utils/storage';

const axiosInstance = axios.create({
  baseURL: API_BASE_URL,
  // 60s, NOT the old 15s. The deployed API cold-starts when it has been idle
  // (measured 22.6s to first byte; render.yaml documents up to ~50s on the free
  // plan). The retry interceptor below only covers GET, so a GET survived a cold
  // start by accident — attempt 2 landed inside the wake-up window. POST had no
  // such luck: login got a single 15s shot against a 22s cold start and ALWAYS
  // failed, which is why a logged-out launch looked like the app was broken.
  // Anything above the worst-case cold start fixes that without retrying POSTs
  // (which would double-submit mock attempts and MCQ answers).
  timeout: 60000,
  headers: { 'Content-Type': 'application/json' },
});

// AuthContext registers a callback here so a 401 (expired/invalid token, e.g.
// after a JWT_SECRET change) can clear the session and route back to login.
let onUnauthorized = null;
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

// STU-064: changing the password kills the old token while other requests may still be
// carrying it. Their 401s wait for the new token to be stored, then see it is different
// from the one they sent and leave the session alone.
let sessionHold = null;
export const holdSession = (promise) => {
  sessionHold = promise.catch(() => {});
  return promise;
};

// AuthContext registers this so a 422 PROFILE_INCOMPLETE (the backend refusing to
// serve class-scoped content because the profile has no class) re-syncs the user and
// routes them into onboarding/CompleteProfile — never silently shows another class.
let onProfileIncomplete = null;
export const setProfileIncompleteHandler = (fn) => { onProfileIncomplete = fn; };

// AuthContext registers this so a 403 LOCKED (the content paywall) raises the unlock
// sheet from wherever it happened. The screens gate their own entry points too, but
// this is the net underneath: any request that slips through a missing check surfaces
// as an invitation to unlock rather than a bare error toast — and, more importantly,
// never as content.
let onContentLocked = null;
export const setContentLockedHandler = (fn) => { onContentLocked = fn; };

// Attach JWT to every request
axiosInstance.interceptors.request.use(
  async (config) => {
    const token = await getToken();
    if (token) config.headers.Authorization = `Bearer ${token}`;
    return config;
  },
  (error) => Promise.reject(error)
);

// Retry transient failures for idempotent GET requests. The Supabase connection
// pooler occasionally resets a connection, which the server surfaces as a 503
// ("Service temporarily unavailable"); network blips/timeouts arrive with no
// response. A couple of quick retries smooth these over so they don't show up as
// "Could not load…" (e.g. Last Year Papers intermittently failing). POST/PUT are
// never auto-retried — that could double-submit (mock attempts, MCQ submits).
const MAX_RETRIES = 2;
const isTransient = (error) => {
  const status = error.response?.status;
  return !error.response || status === 503 || status === 502 || status === 504;
};

// Handle 401 globally + retry transient GET failures
axiosInstance.interceptors.response.use(
  (response) => response,
  async (error) => {
    const status = error.response?.status;
    const config = error.config || {};
    const url = config.url || '';

    const method = (config.method || 'get').toLowerCase();
    if (method === 'get' && isTransient(error)) {
      config.__retryCount = (config.__retryCount || 0) + 1;
      if (config.__retryCount <= MAX_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, 400 * config.__retryCount));
        return axiosInstance(config);
      }
    }

    // Auto-logout on 401, but NOT for the auth endpoints themselves — a wrong
    // password there should surface on the login screen, not wipe the session.
    const isAuthRoute = url.includes('/api/auth/');
    if (status === 401 && !isAuthRoute && onUnauthorized) {
      await sessionHold;
      const now = await getToken();
      const sent = config.headers?.Authorization;
      if (now && sent && sent !== `Bearer ${now}`) return Promise.reject(error);
      console.warn('[AXIOS] 401 on', url, '— clearing stale session and routing to login.');
      onUnauthorized();
    }
    // Backend says the profile is incomplete → refresh scope so AppNavigator sends
    // the user to CompleteProfile instead of showing an error.
    if (status === 422 && error.response?.data?.code === 'PROFILE_INCOMPLETE' && onProfileIncomplete) {
      console.warn('[AXIOS] PROFILE_INCOMPLETE on', url, '— re-syncing profile.');
      onProfileIncomplete();
    }
    // Backend says this content is behind the paywall → raise the unlock sheet.
    if (status === 403 && error.response?.data?.code === 'LOCKED' && onContentLocked) {
      onContentLocked();
    }
    return Promise.reject(error);
  }
);

export default axiosInstance;