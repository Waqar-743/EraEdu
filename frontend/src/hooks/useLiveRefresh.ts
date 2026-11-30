import { useEffect } from 'react';

const MIN_FOCUS_REFRESH_GAP_MS = 10_000;

// Keep open dashboards current after changes from another browser/account
// without creating synchronized polling bursts across 60–100 concurrent users.
// Callers provide a stable callback and handle their own error display.
export const useLiveRefresh = (
  refresh: () => void | Promise<unknown>,
  { intervalMs = 45000, enabled = true }: { intervalMs?: number; enabled?: boolean } = {},
) => {
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let pending = false;
    let lastRunAt = 0;
    let timer: number | undefined;

    const isTakingExam = () =>
      typeof window !== 'undefined' && /^\/quiz\/(take|[^/]+\/attempt)/.test(window.location.pathname);

    const run = async (force = false) => {
      if (disposed || pending || document.visibilityState === 'hidden' || isTakingExam()) return;
      const now = Date.now();
      if (!force && lastRunAt > 0 && now - lastRunAt < MIN_FOCUS_REFRESH_GAP_MS) return;
      pending = true;
      lastRunAt = now;
      try {
        await refresh();
      } catch (error) {
        console.error('Dashboard refresh failed:', error);
      } finally {
        pending = false;
      }
    };

    const scheduleNext = () => {
      if (disposed) return;
      // Spread concurrent classroom clients across a 20% jitter window.
      const jitter = Math.floor(Math.random() * Math.max(1000, Math.round(intervalMs * 0.2)));
      timer = window.setTimeout(() => {
        void run(true).finally(scheduleNext);
      }, intervalMs + jitter);
    };

    void run(true).finally(scheduleNext);

    const onVisible = () => { void run(false); };
    window.addEventListener('focus', onVisible);
    window.addEventListener('online', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('online', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh, intervalMs, enabled]);
};
