// Where the playing track is, in seconds. The player reports it about 4 times a second; kept here instead of in
// App's state, so a report redraws only what shows the time (the seek bar, the lyrics) and not the whole window.
import { useSyncExternalStore } from 'react';

let time = 0;
const subs = new Set();

export const playClock = {
  get: () => time,
  set(t) {
    const v = Number.isFinite(t) ? t : 0;
    if (v === time) return;
    time = v;
    subs.forEach(f => { try { f(v); } catch (err) { console.error('[playClock]', err); } });
  },
  /** f(time) on every change; returns the way to stop */
  subscribe(f) { subs.add(f); return () => subs.delete(f); },
};

/**
 * The position, for a component that shows it. `step` (seconds) rounds it down, so a component that only needs
 * whole seconds (or every 5 s) draws again only when that changes. `on` false: always 0, no redraws.
 */
export function usePlayTime(step = 0, on = true) {
  // off: a component given the time some other way (a preview) never redraws for the player
  const read = () => (!on ? 0 : step ? Math.floor(time / step) * step : time);
  return useSyncExternalStore(playClock.subscribe, read, read);
}
