import React, { useEffect, useLayoutEffect, useRef, useState, useCallback, useContext } from 'react';
import SongActions from './songActions';
import Icon from './Icon';
import MetaLinks from './MetaLinks';
import LyricsNote from './LyricsNote';
import CoverNote from './CoverNote';
import LiquidCover from './LiquidCover';
import FluidBackdrop from './FluidBackdrop';
import { latestChange, playCoverChange, motionOff } from '../utils/liquid';
import LyricsView, { parseLyrics } from './LyricsView';
import QueueList from './QueueList';
import VuMeters from './VuMeters';
import { formatTime, qualityOf, formatBytes, mqaOf } from '../utils/audio';
import { useAppearance } from '../utils/appearance';
import { t } from '../i18n';

// Small artworks the big cover can fly from / back to
const ORIGINS = {
  player: '.player .cover-btn .cover',
  panel: '.right .np-art',
};
const OPEN_MS = 480;
const CLOSE_MS = 420;
const EASE = 'cubic-bezier(.2, .8, .2, 1)';

const visibleEl = (selector) => {
  const el = selector && document.querySelector(selector);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width > 4 && r.height > 4 ? el : null;
};

/** Rect of `el` once the player has left compact mode (measured with transitions paused). */
function settledRect(el) {
  const app = document.querySelector('.app');
  if (!app || !app.classList.contains('np-mode')) return el.getBoundingClientRect();
  const moving = [document.querySelector('.player'), document.querySelector('.p-track')].filter(Boolean);
  moving.forEach(m => { m.style.transition = 'none'; });
  app.classList.remove('np-mode');
  const rect = el.getBoundingClientRect();
  app.classList.add('np-mode');
  void app.offsetWidth; // commit the restored state before transitions come back
  moving.forEach(m => { m.style.transition = ''; });
  return rect;
}

// Windows' own setting, or Settings > Appearance > Reduce motion: the cover then appears and leaves without flying or tilting
const reducedMotion = () => motionOff();

/**
 * Fly a copy of the big cover between its own box and a small artwork elsewhere on screen.
 * The copy lives in <body> (fixed, on top) so the player bar can't cover or clip it.
 * Both endpoints stay hidden during the flight, which sells the "same artwork" illusion.
 */
function flyCover(big, small, direction, toRect, { fromHidden = false } = {}) {
  const from = big.getBoundingClientRect();
  const to = toRect || small.getBoundingClientRect();
  // On narrow windows the lyrics panel can hide the big cover entirely; just fade then
  if (from.width < 8 || to.width < 8) return Promise.resolve();
  const ghost = big.cloneNode(false);
  // Use whichever end already has the picture decoded; otherwise the placeholder
  const loaded = [small, big].map(el => el.querySelector('img')).find(i => i && i.complete && i.naturalWidth > 0);
  if (loaded) {
    const img = document.createElement('img');
    img.src = loaded.currentSrc || loaded.src;
    img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block';
    ghost.appendChild(img);
  } else {
    const fallback = small.querySelector('.cover-fallback') || big.querySelector('.cover-fallback');
    if (fallback) ghost.appendChild(fallback.cloneNode(true));
  }
  const bigRadius = parseFloat(getComputedStyle(big).borderRadius) || 22;
  // Only `transform` is animated so the GPU compositor runs the flight on its own; a busy
  // main thread (mounting the view, the player morphing) can't make it stutter.
  Object.assign(ghost.style, {
    position: 'fixed', left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px`,
    margin: '0', zIndex: '3000', pointerEvents: 'none', transformOrigin: '0 0', transition: 'none', opacity: fromHidden ? '0' : '1', // hidden until its fade starts
    borderRadius: `${bigRadius}px`, boxShadow: '0 24px 60px rgba(0,0,0,.4)', willChange: 'transform', overflow: 'hidden',
  });
  document.body.appendChild(ghost);
  // a cover change still running: the copy shows it too, on the same clock, so it lands where the cover is
  let stopLiquid = null;
  const change = latestChange();
  if (change && !motionOff()) {
    stopLiquid = playCoverChange(ghost, change);
  }

  const scale = to.width / from.width;
  const shrunk = { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${scale})` };
  const full = { transform: 'translate(0px, 0px) scale(1)' };

  big.style.opacity = '0';
  small.style.visibility = 'hidden';
  // Closing from a page where the cover was not on screen (the VU meters): it comes in from a little behind
  // its place while it fades in, and is fully there a third of the way down, so nothing pops in
  const frames = direction === 'open' ? [shrunk, full]
    : fromHidden ? [{ transform: `translate(${from.width * 0.06}px, ${from.height * 0.06}px) scale(.88)` }, shrunk]
      : [full, shrunk];
  // its own clock for the fade, so the flight's fast start does not rush it
  if (fromHidden) ghost.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: 'ease-in-out', fill: 'forwards' });
  const anim = ghost.animate(frames, {
    duration: direction === 'open' ? OPEN_MS : CLOSE_MS,
    easing: EASE,
    fill: 'forwards',
  });
  const cleanup = () => {
    stopLiquid?.();
    ghost.remove();
    small.style.visibility = '';
    if (direction === 'open') big.style.opacity = '';
  };
  return anim.finished.then(cleanup, cleanup);
}

/**
 * The cover rests on a point at its centre: where the mouse touches it, it leans down. Runs only
 * while it is moving, so with the mouse elsewhere (or the option off) it costs nothing.
 */
function useCoverTilt(rootRef, active, strength) {
  useEffect(() => {
    if (!active || reducedMotion()) return undefined;
    const target = { x: 0, y: 0 };
    const now = { x: 0, y: 0 };
    let frame = 0;
    let last = 0;
    const cover = () => rootRef.current?.querySelector('.np-cover');
    const draw = (time) => {
      frame = 0;
      const el = cover();
      if (!el) return;
      const k = 1 - Math.exp(-(time - (last || time - 16)) / 90);
      last = time;
      now.x += (target.x - now.x) * k;
      now.y += (target.y - now.y) * k;
      const settled = Math.abs(target.x - now.x) < 0.02 && Math.abs(target.y - now.y) < 0.02;
      if (settled && !target.x && !target.y) {
        now.x = 0; now.y = 0; last = 0;
        el.style.transform = '';
        el.style.willChange = '';
        return;
      }
      el.style.willChange = 'transform';
      el.style.transform = `perspective(1100px) rotateX(${now.x.toFixed(3)}deg) rotateY(${now.y.toFixed(3)}deg)`;
      if (settled) { last = 0; return; } // still until the mouse moves again
      frame = requestAnimationFrame(draw);
    };
    const wake = () => { if (!frame) frame = requestAnimationFrame(draw); };
    const move = (e) => {
      const el = cover();
      if (!el) return;
      // measured from the layout, which ignores the turn: the area that reacts stays the flat
      // cover's, so the edge can't flicker in and out as it leans away
      const box = el.offsetParent?.getBoundingClientRect() || { left: 0, top: 0 };
      const w = el.offsetWidth / 2;
      const h = el.offsetHeight / 2;
      const nx = (e.clientX - (box.left + el.offsetLeft + w)) / w;
      const ny = (e.clientY - (box.top + el.offsetTop + h)) / h;
      const over = Math.abs(nx) <= 1 && Math.abs(ny) <= 1;
      const x = over ? -ny * strength : 0;
      const y = over ? nx * strength : 0;
      if (x === target.x && y === target.y) return;
      target.x = x;
      target.y = y;
      wake();
    };
    const leave = () => { target.x = 0; target.y = 0; wake(); };
    window.addEventListener('pointermove', move, { passive: true });
    document.documentElement.addEventListener('pointerleave', leave);
    return () => {
      window.removeEventListener('pointermove', move);
      document.documentElement.removeEventListener('pointerleave', leave);
      cancelAnimationFrame(frame);
      const el = cover();
      if (el) { el.style.transform = ''; el.style.willChange = ''; }
    };
  }, [rootRef, active, strength]);
}

/**
 * Full-window "now playing". Big artwork in the middle; the Lyrics / Queue buttons open a
 * side panel (50/50). With no panel open, the art is centred with details about the track.
 */
const NowPlayingFullscreen = ({ currentFile, playing = true, onSeek, signal, queueFiles = [], onPlayQueued, onMoveQueued, onRemoveQueued, initialPanel, origin = 'player', closeRequested, onClosingStart, onClose }) => {
  const hasLyrics = !!parseLyrics(currentFile?.metadata?.lyrics).lines.length;
  const [panel, setPanel] = useState(initialPanel !== undefined ? initialPanel : (hasLyrics ? 'lyrics' : null));
  const [phase, setPhase] = useState('entering'); // entering → open → leaving
  const rootRef = useRef(null);
  const { playCounts } = useContext(SongActions);
  const closingRef = useRef(false);
  const look = useAppearance();
  useCoverTilt(rootRef, look.coverTilt && phase === 'open', look.tiltStrength);
  // Cover only: everything else (top bar, text, panels, the player bar) fades away
  const [coverOnly, setCoverOnly] = useState(false);
  const [peek, setPeek] = useState(false); // the "show all" button while the mouse moves
  useEffect(() => {
    document.documentElement.classList.toggle('np-cover-only', coverOnly);
    return () => document.documentElement.classList.remove('np-cover-only');
  }, [coverOnly]);
  // The player bar steps down out of the way after 5 s unused; the mouse near the bottom edge brings it back, and
  // once the mouse leaves the bar the 5 s start again. Never while the mouse is on it, a menu of it is open, or a
  // control in it has the keyboard.
  const [barAway, setBarAway] = useState(false);
  useEffect(() => {
    document.documentElement.classList.toggle('np-bar-away', barAway);
    return () => document.documentElement.classList.remove('np-bar-away');
  }, [barAway]);
  useEffect(() => {
    if (phase !== 'open') return undefined;
    const bar = () => document.querySelector('.app.np-mode .player');
    let t = null;
    const busy = (b) => b && (b.matches(':hover') || b.querySelector('.popover') || (b.contains(document.activeElement) && document.activeElement.matches(':focus-visible')));
    const arm = () => {
      clearTimeout(t);
      t = setTimeout(() => { t = null; if (busy(bar())) arm(); else setBarAway(true); }, 5000);
    };
    const move = (e) => {
      const b = bar();
      if (b && b.contains(e.target)) { clearTimeout(t); t = null; setBarAway(false); return; }
      if (e.clientY > window.innerHeight - 110) setBarAway(false);
      if (!t) arm();
    };
    arm();
    window.addEventListener('mousemove', move, { passive: true });
    return () => { window.removeEventListener('mousemove', move); clearTimeout(t); setBarAway(false); };
  }, [phase]);

  useEffect(() => {
    if (!coverOnly) return undefined;
    let t = null;
    const move = () => { setPeek(true); clearTimeout(t); t = setTimeout(() => setPeek(false), 1800); };
    window.addEventListener('mousemove', move);
    return () => { window.removeEventListener('mousemove', move); clearTimeout(t); setPeek(false); };
  }, [coverOnly]);

  // Opening: the big cover grows out of the small artwork that was clicked
  useLayoutEffect(() => {
    const big = rootRef.current?.querySelector('.np-cover');
    const small = visibleEl(ORIGINS[origin]) || visibleEl(ORIGINS.player);
    if (!big || !small || reducedMotion()) { setPhase('open'); return; }
    flyCover(big, small, 'open').then(() => setPhase('open'));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Closing: shrink back into the artwork it came from (or the player bar's)
  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setPhase('leaving');
    const big = rootRef.current?.querySelector('.np-cover');
    const small = visibleEl(ORIGINS[origin]) || visibleEl(ORIGINS.player);
    // The player is about to grow back from its compact form, so measure where its mini
    // cover will end up (not where it is now) and let both animations run together
    const toRect = small && small.closest('.player') ? settledRect(small) : null;
    if (big) big.style.transform = ''; // the flight starts from the flat cover
    onClosingStart?.();
    if (!big || !small || reducedMotion()) { onClose(); return; }
    flyCover(big, small, 'close', toRect, { fromHidden: !!rootRef.current?.classList.contains('vu-mode') }).then(onClose);
  }, [origin, onClose, onClosingStart]);

  // The player bar's artwork toggles the view too; App asks us to close with the animation
  useEffect(() => { if (closeRequested) requestClose(); }, [closeRequested, requestClose]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') { if (document.documentElement.classList.contains('np-cover-only')) setCoverOnly(false); else requestClose(); return; }
      if (e.target.tagName === 'INPUT' || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() === 'h') setCoverOnly(v => !v);
      if (e.key.toLowerCase() === 'l') setPanel(p => (p === 'lyrics' ? null : 'lyrics'));
      if (e.key.toLowerCase() === 'q') setPanel(p => (p === 'queue' ? null : 'queue'));
      if (e.key.toLowerCase() === 'v') setPanel(p => (p === 'vu' ? null : 'vu'));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [requestClose]);

  const m = currentFile?.metadata || {};
  const q = currentFile ? qualityOf(currentFile) : null;
  const toggle = (name) => setPanel(p => (p === name ? null : name));
  const details = [
    m.year && { label: t('Year'), value: m.year },
    m.genre && { label: t('Genre'), value: m.genre },
    m.track ? { label: t('Track'), value: m.disc > 1 ? `${m.disc}-${m.track}` : m.track } : null,
    m.duration && { label: t('Length'), value: formatTime(m.duration) },
    { label: t('Plays'), value: (playCounts || {})[currentFile?.path] || 0 },
    m.bitrate && { label: t('Bitrate'), value: `${Math.round(m.bitrate / 1000).toLocaleString()} kbps` },
    currentFile?.size && { label: t('Size'), value: formatBytes(currentFile.size) },
  ].filter(Boolean);

  return (
    <section ref={rootRef} className={`np-full ${panel && panel !== 'vu' ? 'with-panel' : ''} ${panel === 'vu' ? 'vu-mode' : ''} np-${phase} ${coverOnly ? 'cover-only' : ''}`} aria-label={t('Now playing')}>
      {coverOnly && (
        <button className={`np-reveal ${peek ? 'show' : ''}`} onClick={() => setCoverOnly(false)} title={t('Show everything (H or Esc)')}>
          <Icon name="eye" />
        </button>
      )}
      <div className="np-backdrop">
        <FluidBackdrop file={currentFile} />
      </div>

      <header className="np-top np-fade">
        <button className="icon-btn" onClick={requestClose} title={t('Close (Esc)')}><Icon name="chevron" /></button>
        <div className="np-top-title">
          <span className="eyebrow" style={{ margin: 0 }}>{t('Now playing')}</span>
          <b>{m.album || t('Unknown album')}</b>
        </div>
        <div className="np-top-actions">
          <button className="np-pill icon-only" onClick={() => setCoverOnly(true)} title={t('Cover only (H)')}>
            <Icon name="eyeOff" />
          </button>
          <button className={`np-pill ${panel === 'lyrics' ? 'on' : ''}`} onClick={() => toggle('lyrics')} title={t('Lyrics (L)')}>
            <Icon name="lyrics" />{t('Lyrics')}
          </button>
          <button className={`np-pill ${panel === 'queue' ? 'on' : ''}`} onClick={() => toggle('queue')} title={t('Queue (Q)')}>
            <Icon name="queue" />{t('Queue')}{queueFiles.length ? <span className="np-count">{queueFiles.length}</span> : null}
          </button>
          <button className={`np-pill ${panel === 'vu' ? 'on' : ''}`} onClick={() => toggle('vu')} title={t('VU meters (V)')}>
            <Icon name="vu" />VU
          </button>
        </div>
      </header>

      <div className="np-body">
        {/* the VU page: both meters across the whole view, the cover and the panels out of the way */}
        {panel === 'vu' && (
          <div className="np-vu">
            <VuMeters active={phase !== 'leaving'} label={q ? (q.bits === 1 ? q.label : q.rate ? `PCM ${(q.rate / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} kHz` : q.label) : null} />
          </div>
        )}
        <div className="np-hero">
          <LiquidCover file={currentFile} className="np-cover" coverKey={`c-${currentFile?.path}`} />
          <div className="np-info np-fade">
            <h1 title={m.title || currentFile?.name}>{m.title || currentFile?.name || t('Nothing playing')}</h1>
            <div className="np-sub"><MetaLinks file={currentFile} /></div>
            <CoverNote file={currentFile} />
            {currentFile && (
              <div className="np-badges">
                <span className={`badge b-${q.tier} mono`}>{q.label}</span>
                {mqaOf(currentFile) && <span className={`badge ${mqaOf(currentFile).cls} mono`}>{mqaOf(currentFile).short}</span>}
                {signal && <span className={`badge ${signal.bitPerfect ? 'b-lossless' : 'b-cached'}`}>{signal.verdict}</span>}
                {signal?.outSpec && <span className="badge b-lossy mono">{t('out {outSpec}', { outSpec: signal.outSpec })}</span>}
              </div>
            )}
            {!panel && details.length > 0 && (
              <dl className="np-details">
                {details.map(d => <div key={d.label}><dt>{d.label}</dt><dd className="mono">{d.value}</dd></div>)}
              </dl>
            )}
          </div>
        </div>

        <div className="np-panel np-fade">
          <div className="np-panel-inner">
            {panel === 'lyrics' && (hasLyrics
              ? <><LyricsView lyrics={m.lyrics} playing={playing} onSeek={onSeek} className="np-lyrics" scrollMs={look.lyricSpeed} /><LyricsNote file={currentFile} /></>
              : (
                <div className="np-empty">
                  <Icon name="lyrics" />
                 {t('No lyrics for this track')}
                  <small>{t('Search the lyrics sources, or type them in.')}</small>
                  <LyricsNote file={currentFile} />
                </div>
              ))}
            {panel === 'queue' && (
              <div className="np-queue">
                {queueFiles.length > 0 && <div className="section-head" style={{ margin: '0 8px 8px' }}><span>{t('Up next')}</span><span className="badge b-lossy">{queueFiles.length}</span></div>}
                {queueFiles.length === 0 && (
                  <div className="np-empty">
                    <Icon name="queue" />
                   {t('Nothing queued after this track')}
                    <small>{t('Play an album, playlist or the library to fill the queue.')}</small>
                  </div>
                )}
                {queueFiles.length > 0 && <QueueList files={queueFiles} numbered showQuality onPlay={onPlayQueued} onMove={onMoveQueued} onRemove={onRemoveQueued} />}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};

export default NowPlayingFullscreen;
