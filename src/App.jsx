import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import Sidebar from './components/Sidebar';
import Header from './components/Header';
import SongList from './components/SongList';
import PlayerBar from './components/PlayerBar';
import Homepage from './components/Homepage';
import FavoritesView from './components/FavoritesView';
import RecentView from './components/RecentView';
import FoldersView from './components/FoldersView';
import PlaylistsView from './components/PlaylistsView';
import ArtistsView from './components/ArtistsView';
import AlbumsView from './components/AlbumsView';
import SpectrumModal from './components/SpectrumModal';
import { QualityNotice, useQualityFlags } from './components/QualityCheck';
import RightPanel from './components/RightPanel';
import NowPlayingFullscreen from './components/NowPlayingFullscreen';
import Icon from './components/Icon';
import SearchView from './components/SearchView';
import SettingsView from './components/SettingsView';
import EqSettingsView from './components/EqSettingsView';
import Modal from './components/Modal'; // Import the new Modal component
import { albumIndex, albumAtEnd, nextAlbum } from './utils/albums';
import { answer as remoteAnswer, resolveSource as remoteSource, trackOut as remoteTrackOut } from './remote/hostQuery';
import { isTheme, themeKind } from './utils/themes';
import useCoverAccent from './hooks/useCoverAccent';
import { smartTracks, forSaving } from './utils/smartPlaylist';
import { sortAlbumTracks, computeSignalPath, matchesSource, storageOf, qualityOf, findDuplicates, dedupeTracks, coverTargets, albumQuery, bumpCovers, bumpArtist, setCoverPreview, clearCoverPreview } from './utils/audio';
import { parseLyrics } from './components/LyricsView';
import { DialogHost, confirmDialog, alertDialog, Progress } from './components/ui';
import useSound, { soundSummary } from './hooks/useSound';
import { useAppearance } from './utils/appearance';
import useEq from './hooks/useEq';
import StorageDialog from './components/StorageDialog';
import { SOURCE_HELP, QUALITY_HELP } from './utils/badges';
import OverflowTooltip from './components/OverflowTooltip';
import SongActions from './components/songActions';
import Presence from './components/Presence';
import DashboardView from './components/DashboardView';
import TitleBar from './components/TitleBar';
import FpsMeter from './components/FpsMeter';
import LyricsDialog from './components/LyricsDialog';
import MetadataDialog from './components/MetadataDialog';
import { WhatsNewDialog } from './components/WhatsNew';
import { notesToShow } from './utils/whatsNew';
import pkg from '../package.json';
import CoverDialog from './components/CoverDialog';
import { useUpdateStatus } from './components/UpdateStatus';
import { ipcOn, ipcOff } from './utils/ipc';
import { playClock, usePlayTime } from './utils/playClock';
import { t, useLanguage, Relabel } from './i18n';

// localStorage can throw (private mode, blocked storage); UI prefs are optional
const readPref = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const writePref = (key, value) => { try { localStorage.setItem(key, value); } catch { /* ignore */ } };

// Fisher–Yates
const shuffleArray = (list) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

function App() {
  // a new language: App keeps its state (what plays, the queue, the page) and draws its views again (Relabel below)
  useLanguage();
  const [isInfoModalOpen, setIsInfoModalOpen] = useState(false); // State for the new modal
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const handleTrackEndedRef = useRef(null); // Stable ref to handleTrackEnded to avoid stale closures
  const playerEventsRef = useRef({});
  const handleDeviceChangeRef = useRef(null);
  const unshuffledQueueRef = useRef(null);
  const toastTimeoutRef = useRef(null); // Ref to store toast timeout ID
  const isScanningRef = useRef(false); // Ref to prevent concurrent scans
  const [musicFiles, setMusicFiles] = useState([]);
  const [playQueue, setPlayQueue] = useState([]);
  const [currentFile, setCurrentFile] = useState(null);
  const [currentIndex, setCurrentIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  // The position is not App state: a report (about 4 a second) would draw the whole window again. The seek bar
  // and the lyrics follow utils/playClock themselves; what App does with the time listens to it below.
  const setCurrentTime = playClock.set;
  const playTime5 = usePlayTime(5); // Windows' media controls are told the position every 5 s

  const [devices, setDevices] = useState([]);
  // the output chosen last time, from the first moment: a track played before the device list arrives goes there too
  const [selectedDevice, setSelectedDevice] = useState(() => readPref('tc-device') || '-1');
  const applyDevicesRef = useRef(null);
  const lostDeviceRef = useRef(null); // the output that went away, to go back to when it returns
  const [volume, setVolume] = useState(() => {
    const v = Number(readPref('tc-volume'));
    return Number.isFinite(v) && readPref('tc-volume') !== null ? Math.max(0, Math.min(100, v)) : 100;
  });
  const [audioOut, setAudioOut] = useState(null);
  const [dsdInfo, setDsdInfo] = useState(null); // how the DSD file playing reaches the DAC
  const [outputInfo, setOutputInfo] = useState(null); // the device in use: name, Bluetooth
  const showToastRef = useRef(null);
  const [libraryReady, setLibraryReady] = useState(false);
  const qualityFlags = useQualityFlags(libraryReady); // tracks the background quality check marks
  const [advanceTick, setAdvanceTick] = useState(0); // bumps on every gapless advance

  const [loopMode, setLoopMode] = useState('none'); // 'none', 'all', 'one'
  const [isShuffle, setIsShuffle] = useState(false);

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => readPref('tc-sidebar-collapsed') === '1');
  // the right side panel (now playing, signal path, lyrics, up next) can be put away for more room
  const [rightHidden, setRightHidden] = useState(() => readPref('tc-right-hidden') === '1');
  const [searchQuery, setSearchQuery] = useState('');
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [downloadToasts, setDownloadToasts] = useState([]);
  const [currentView, setCurrentView] = useState('home');

  const [favorites, setFavorites] = useState([]);
  const [recentPlayed, setRecentPlayed] = useState([]);
  const [playlists, setPlaylists] = useState([]);
  const [disabledDevices, setDisabledDevices] = useState([]);

  const [currentFolderPath, setCurrentFolderPath] = useState(localStorage.getItem('musicFolderPath') || '');
  const [musicFolderList, setMusicFolderList] = useState([]);

  const [toastMessage, setToastMessage] = useState('');
  const [toastType, setToastType] = useState('success');
  const [playlistModalData, setPlaylistModalData] = useState(null);
  const [spectrumFile, setSpectrumFile] = useState(null);
  // the player skips the crossfade into the next track of the same album and under repeat-one: why, for the signal path
  const [crossfadeSkip, setCrossfadeSkip] = useState(null);
  useEffect(() => {
    const on = (e, x) => setCrossfadeSkip(x?.skip || null);
    ipcOn(window.ipcRenderer, 'player:crossfade', on);
    return () => ipcOff(window.ipcRenderer, 'player:crossfade', on);
  }, []);
  const [selectedAlbum, setSelectedAlbum] = useState(null);
  const [selectedArtist, setSelectedArtist] = useState(null);
  const [artistTab, setArtistTab] = useState('songs');
  // Extra copies of the same track: skipped everywhere unless turned off (Settings -> Library)
  const [skipDuplicates, setSkipDuplicatesState] = useState(true);
  useEffect(() => { window.ipcRenderer.invoke('load-store', 'settings').then(s => { if (s && s.skipDuplicates === false) setSkipDuplicatesState(false); }).catch(() => {}); }, []);
  const saveSetting = async (patch) => {
    const s = (await window.ipcRenderer.invoke('load-store', 'settings')) || {};
    await window.ipcRenderer.invoke('save-store', 'settings', { ...(Array.isArray(s) ? {} : s), ...patch });
  };
  const setSkipDuplicates = (v) => { setSkipDuplicatesState(v); return saveSetting({ skipDuplicates: v }); };
  // when an album ends, another one follows: the artist's next album, else the one beside it in Albums
  const [autoContinue, setAutoContinueState] = useState(true);
  useEffect(() => { window.ipcRenderer.invoke('load-store', 'settings').then(s => { if (s && s.autoContinue === false) setAutoContinueState(false); }).catch(() => {}); }, []);
  const setAutoContinue = (v) => { setAutoContinueState(v); return saveSetting({ autoContinue: v }); };
  const continuedRef = useRef({ from: null, played: new Set(), album: false });
  // the Artists page: album artists only ('album', the default) or everyone credited ('all')
  const [artistFilter, setArtistFilterState] = useState('album');
  useEffect(() => { window.ipcRenderer.invoke('load-store', 'settings').then(s => { if (s?.artistFilter === 'all') setArtistFilterState('all'); }).catch(() => {}); }, []);
  const setArtistFilter = (v) => { setArtistFilterState(v); return saveSetting({ artistFilter: v }); };
  // Quality check in the background (Settings > Library): off until turned on
  const [qualityBackground, setQualityBackgroundState] = useState(false);
  useEffect(() => { window.ipcRenderer.invoke('load-store', 'settings').then(s => { if (s?.qualityBackground === true) setQualityBackgroundState(true); }).catch(() => {}); }, []);
  // Quality check's Copy as text ends with "Checked with TeleCloud" unless turned off
  const [qualityCopySign, setQualityCopySignState] = useState(true);
  useEffect(() => { window.ipcRenderer.invoke('load-store', 'settings').then(s => { if (s?.qualityCopySign === false) setQualityCopySignState(false); }).catch(() => {}); }, []);
  const setQualityCopySign = (v) => { setQualityCopySignState(v); return saveSetting({ qualityCopySign: v }); };
  const setQualityBackground = async (v) => { setQualityBackgroundState(v); await saveSetting({ qualityBackground: v }); return window.ipcRenderer.invoke('quality:enable', v); };
  const [theme, setTheme] = useState(() => {
    const saved = readPref('tc-theme');
    if (isTheme(saved)) return saved;
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  });

  // New shell UI state
  const [sourceFilter, setSourceFilter] = useState('all'); // 'all' | 'local' | 'cloud'
  const [lyricsCollapsed, setLyricsCollapsed] = useState(() => readPref('tc-lyrics-collapsed') === '1');
  const [nowPlaying, setNowPlaying] = useState(null); // null, or { panel } when the full-window view is open
  // where the EQ goes back to (the view it was opened from, and the Settings tab), and the tab Settings opens on
  const eqReturn = useRef(null);
  const [settingsTab, setSettingsTab] = useState(null);
  const [audioSettings, setAudioSettings] = useState({});
  const [syncStatus, setSyncStatus] = useState(null);
  const [syncProgress, setSyncProgress] = useState(null);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState(null);
  const [createPlaylistSignal, setCreatePlaylistSignal] = useState(0);
  // TeleCloud storages (up to 5 chats) and the "Back up to…" dialog
  const [storages, setStorages] = useState([]);
  const [storageDialog, setStorageDialog] = useState(null); // { files, label }
  const [tcStorageFilter, setTcStorageFilter] = useState('all');
  const refreshStorages = useCallback(() => {
    window.ipcRenderer.invoke('telecloud-sync:storages').then(r => setStorages(r?.success ? r.storages : [])).catch(() => setStorages([]));
  }, []);
  useEffect(() => { refreshStorages(); }, [syncStatus?.isAuthenticated, currentView, refreshStorages]);
  useEffect(() => {
    const onStopped = () => refreshStorages();
    ipcOn(window.ipcRenderer, 'telecloud-sync:stopped', onStopped);
    return () => ipcOff(window.ipcRenderer, 'telecloud-sync:stopped', onStopped);
  }, [refreshStorages]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    writePref('tc-theme', theme);
    writePref(`tc-theme-${themeKind(theme)}`, theme); // what the top bar button comes back to
  }, [theme]);
  useEffect(() => writePref('tc-sidebar-collapsed', isSidebarCollapsed ? '1' : '0'), [isSidebarCollapsed]);
  useEffect(() => writePref('tc-right-hidden', rightHidden ? '1' : '0'), [rightHidden]);
  useEffect(() => writePref('tc-lyrics-collapsed', lyricsCollapsed ? '1' : '0'), [lyricsCollapsed]);

  // Audio settings feed the signal path; they change from Settings, so refresh on navigation
  useEffect(() => {
    window.ipcRenderer.invoke('get-audio-settings').then(s => s && setAudioSettings(s)).catch(() => {});
  }, [currentView, currentFile]);

  // TeleCloud status for the home card and sidebar
  useEffect(() => {
    const ipc = window.ipcRenderer;
    const refresh = () => ipc.invoke('telecloud-sync:check-auth').then(r => r?.success && setSyncStatus(r)).catch(() => {});
    refresh();
    let idle;
    const onProgress = (event, p) => {
      setSyncProgress(p);
      // The backend has no "finished" event; hide the bar once updates stop arriving
      clearTimeout(idle);
      idle = setTimeout(() => { setSyncProgress(null); refresh(); }, 15000);
    };
    const onStopped = () => { setSyncProgress(null); refresh(); };
    ipcOn(ipc, 'telecloud-sync:progress', onProgress);
    ipcOn(ipc, 'telecloud-sync:stopped', onStopped);
    ipcOn(ipc, 'telecloud-sync:session-ended', onStopped);
    const timer = setInterval(refresh, 60000);
    return () => {
      ipcOff(ipc, 'telecloud-sync:progress', onProgress);
      ipcOff(ipc, 'telecloud-sync:stopped', onStopped);
      ipcOff(ipc, 'telecloud-sync:session-ended', onStopped);
      clearInterval(timer);
      clearTimeout(idle);
    };
  }, []);

  // EQ (bands, history, AutoEQ choices; persisted and sent to the player by the hook)
  const eq = useEq(selectedDevice);
  // Settings > Sound: tone, space, effects, correction, headroom, A/B
  const snd = useSound(eq);
  const look = useAppearance(); // Settings > Appearance: the waveform seek bar, and more
  // the player says when the sound goes over 0 dBFS after the EQ and the sound settings
  const [clipping, setClipping] = useState(false);
  useEffect(() => {
    const on = (e, d) => setClipping(!!d?.clipping);
    ipcOn(window.ipcRenderer, 'player:clip', on);
    return () => ipcOff(window.ipcRenderer, 'player:clip', on);
  }, []);
  // while paused, the DAC can be free for other apps; taking it back means sending the next track again
  const [dacReleased, setDacReleased] = useState(false);
  useEffect(() => {
    const on = (e, v) => { setDacReleased(!!v); if (!v) setAdvanceTick(t => t + 1); };
    ipcOn(window.ipcRenderer, 'player:released', on);
    return () => ipcOff(window.ipcRenderer, 'player:released', on);
  }, []);
  const eqEnabled = eq.enabled;
  const setEqEnabled = eq.setEnabled;

  // Keyboard shortcuts state
  const [keyboardShortcuts, setKeyboardShortcuts] = useState({
    playPause: 'Space',
    next: 'ArrowRight',
    previous: 'ArrowLeft',
    volumeUp: 'ArrowUp',
    volumeDown: 'ArrowDown',
    seekForward: 'Ctrl+ArrowRight',
    seekBackward: 'Ctrl+ArrowLeft',
    toggleMute: 'M',
    togglePanel: 'Ctrl+J',
  });
  const [isMuted, setIsMuted] = useState(false);

  // Scan progress state
  const [scanProgress, setScanProgress] = useState(null); // { type: 'scanning'|'refreshing', status: 'inProgress'|'done', message: string }

  // 🛡️ Ref to track previous folder list and prevent unnecessary watcher restarts
  const previousFoldersRef = useRef(null);

  // 🛡️ Ref to track current file for event listeners (avoids re-registering on every track change)
  const currentFileRef = useRef(currentFile);

  // ---- Listening history: count a play once enough of the track was actually heard
  const [playCounts, setPlayCounts] = useState({});
  const [lastPlayed, setLastPlayed] = useState({});
  useEffect(() => {
    // the history can grow from elsewhere too (other windows, imports): re-read the counts when it does
    let t = null;
    const load = () => {
      window.ipcRenderer.invoke('stats:counts').then(c => setPlayCounts(c || {})).catch(() => {});
      window.ipcRenderer.invoke('stats:last-played').then(c => setLastPlayed(c || {})).catch(() => {});
    };
    const onChange = () => { clearTimeout(t); t = setTimeout(load, 400); };
    load();
    ipcOn(window.ipcRenderer, 'stats:changed', onChange);
    // the library changed (files moved, renamed, rescanned): re-read, which re-attaches moved tracks
    window.addEventListener('telecloud:library-changed', onChange);
    return () => { clearTimeout(t); ipcOff(window.ipcRenderer, 'stats:changed', onChange); window.removeEventListener('telecloud:library-changed', onChange); };
  }, []);
  useEffect(() => {
    // an import (Settings > Library > Your data), or tracks it was waiting for showing up: read the lists again
    const onData = () => {
      window.ipcRenderer.invoke('load-store', 'favorites').then(d => setFavorites(Array.isArray(d) ? d : []));
      window.ipcRenderer.invoke('load-store', 'playlists').then(d => setPlaylists(Array.isArray(d) ? d : []));
    };
    ipcOn(window.ipcRenderer, 'data:changed', onData);
    return () => ipcOff(window.ipcRenderer, 'data:changed', onData);
  }, []);
  const listenRef = useRef({ path: null });

  // tell the play counts (and the Dashboard) when the set of library paths changes
  useEffect(() => { if (musicFiles.length) window.dispatchEvent(new Event('telecloud:library-changed')); }, [musicFiles]);

  // ---- Lyrics: the dialog, and lyrics found online for the playing track (shown before they are saved)
  const [lyricsFile, setLyricsFile] = useState(null);
  const [lyricsFound, setLyricsFound] = useState(null); // { path, label, lyrics }
  const [metaFiles, setMetaFiles] = useState(null); // tracks open in the tag editor
  const update = useUpdateStatus();
  const [showFps, setShowFps] = useState(() => { try { return localStorage.getItem('show-fps') === '1'; } catch { return false; } });
  useEffect(() => {
    const on = () => { try { setShowFps(localStorage.getItem('show-fps') === '1'); } catch { /* ignore */ } };
    window.addEventListener('telecloud:fps', on);
    return () => window.removeEventListener('telecloud:fps', on);
  }, []);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  useEffect(() => {
    const onSaved = (e, { path, lyrics }) => {
      const patchFile = (f) => (f && f.path === path ? { ...f, metadata: { ...f.metadata, lyrics } } : f);
      setMusicFiles(prev => prev.map(patchFile));
      setCurrentFile(patchFile);
      setLyricsFound(f => (f?.path === path ? null : f));
    };
    ipcOn(window.ipcRenderer, 'lyrics:saved', onSaved);
    return () => ipcOff(window.ipcRenderer, 'lyrics:saved', onSaved);
  }, []);
  // Last.fm and ListenBrainz "now playing" (each ignored when not connected)
  useEffect(() => {
    const m = currentFile?.metadata;
    if (!m) return;
    const t = { artist: m.artist, title: m.title || currentFile.name, album: m.album, duration: m.duration };
    window.ipcRenderer.invoke('lastfm:now-playing', t).catch(() => {});
    window.ipcRenderer.invoke('listenbrainz:now-playing', t).catch(() => {});
  }, [currentFile?.path]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const f = currentFile;
    setLyricsFound(null);
    if (!f || f.metadata?.lyrics) return undefined;
    let alive = true;
    (async () => {
      const o = await window.ipcRenderer.invoke('lyrics:options').catch(() => null);
      if (!o?.search || !alive) return;
      const m = f.metadata || {};
      const r = await window.ipcRenderer.invoke('lyrics:search', { track: { path: f.path, title: m.title || f.name, artist: m.artist, album: m.album, duration: m.duration } }).catch(() => null);
      const best = r?.results?.find(x => x.score >= 0.7);
      if (!alive || !best) return;
      if (o.autoSave) window.ipcRenderer.invoke('lyrics:save', { path: f.path, lyrics: best.lyrics });
      else setLyricsFound({ path: f.path, label: o.sources?.[best.source]?.label || best.source, lyrics: best.lyrics });
    })();
    return () => { alive = false; };
  }, [currentFile?.path]); // eslint-disable-line react-hooks/exhaustive-deps
  // ---- What's new: once, the first time this version opens after an update
  const [whatsNew, setWhatsNew] = useState(null);
  useEffect(() => {
    window.ipcRenderer.invoke('load-store', 'settings').then(async (s) => {
      const settings = s && !Array.isArray(s) ? s : {};
      const notes = notesToShow(settings.lastSeenVersion, pkg.version, !!settings.musicFolderList?.length);
      if (notes.length) setWhatsNew(notes);
      if (settings.lastSeenVersion !== pkg.version) {
        const fresh = (await window.ipcRenderer.invoke('load-store', 'settings')) || {};
        await window.ipcRenderer.invoke('save-store', 'settings', { ...(Array.isArray(fresh) ? {} : fresh), lastSeenVersion: pkg.version });
      }
    }).catch(() => {});
  }, []);

  // ---- Discord status: tell the main process what is playing; seeks show up as a jump in time
  const discordSent = useRef({ path: null, pos: 0, at: 0 });
  const sendDiscord = (file, playing, position) => {
    discordSent.current = { path: file?.path || null, pos: position, at: performance.now(), playing };
    const m = file?.metadata;
    window.ipcRenderer.invoke('discord:update', {
      track: file ? { path: file.path, title: m?.title || file.name, artist: m?.artist, album: m?.album, albumArtist: m?.albumArtist, duration: m?.duration || 0 } : null,
      playing, position,
    }).catch(() => {});
  };
  useEffect(() => { sendDiscord(currentFile, isPlaying, playClock.get()); }, [currentFile?.path, currentFile?.metadata?.title, currentFile?.metadata?.artist, currentFile?.metadata?.album, isPlaying]); // eslint-disable-line react-hooks/exhaustive-deps
  // what the time listeners below need from this render
  const nowRef = useRef({});
  nowRef.current = { currentFile, isPlaying };
  useEffect(() => playClock.subscribe((time) => {
    const { currentFile: f, isPlaying: playing } = nowRef.current;
    const d = discordSent.current;
    if (!f || d.path !== f.path) return;
    const expected = d.pos + (d.playing ? (performance.now() - d.at) / 1000 : 0);
    if (Math.abs(time - expected) > 2.5) sendDiscord(f, playing, time);
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Album covers: the dialog, and a cover found online for the playing album (shown before it is saved)
  const [coverFiles, setCoverFiles] = useState(null);
  const [coverFound, setCoverFound] = useState(null); // { paths, label, image }
  useEffect(() => {
    const onSaved = (e, { paths, files }) => {
      const byPath = new Map((files || []).map(f => [f.path, f]));
      if (byPath.size) {
        setMusicFiles(prev => prev.map(f => byPath.get(f.path) || f));
        setCurrentFile(f => (f && byPath.has(f.path) ? byPath.get(f.path) : f));
      }
      bumpCovers(paths);
      setCoverFound(f => (f && paths.some(p => f.paths.includes(p)) ? null : f));
    };
    ipcOn(window.ipcRenderer, 'covers:saved', onSaved);
    const onArtist = (e, { name }) => bumpArtist(name);
    ipcOn(window.ipcRenderer, 'artists:saved', onArtist);
    // MQA found by reading the audio: the badge and the quality filter follow straight away
    const onMqa = (e, { path: p, mqa, mqaRate }) => setMusicFiles(prev => prev.map(f => (f.path === p ? { ...f, mqa, mqaRate } : f)));
    ipcOn(window.ipcRenderer, 'library:mqa', onMqa);
    return () => {
      ipcOff(window.ipcRenderer, 'covers:saved', onSaved);
      ipcOff(window.ipcRenderer, 'artists:saved', onArtist);
      ipcOff(window.ipcRenderer, 'library:mqa', onMqa);
    };
  }, []);
  useEffect(() => {
    const f = currentFile;
    if (f && coverFound?.paths.includes(f.path)) return undefined; // the next track of the same album
    setCoverFound(null);
    clearCoverPreview();
    if (!f) return undefined;
    let alive = true;
    (async () => {
      const o = await window.ipcRenderer.invoke('covers:options').catch(() => null);
      if (!o?.search || !alive) return;
      if (await window.ipcRenderer.invoke('covers:has', { path: f.path }).catch(() => true)) return;
      const targets = coverTargets([f], musicFiles);
      const q = albumQuery(targets);
      if (!q.album || !alive) return; // nothing to go on: the dialog can still search by hand
      const paths = targets.map(t => t.path);
      const r = await window.ipcRenderer.invoke('covers:search', { query: { ...q, paths }, auto: true }).catch(() => null);
      const best = r?.results?.find(x => x.score >= 0.7);
      if (!alive || !best) return;
      if (o.autoSave) window.ipcRenderer.invoke('covers:save', { paths, image: best.image, onlyMissing: true });
      else {
        setCoverPreview(paths, best.thumb);
        setCoverFound({ paths, label: o.sources?.[best.source]?.label || best.source, image: best.image });
      }
    })();
    return () => { alive = false; };
  }, [currentFile?.path]); // eslint-disable-line react-hooks/exhaustive-deps
  const flushListen = () => {
    const r = listenRef.current;
    listenRef.current = { path: null };
    if (!r.file || r.listened < 1) return;
    const m = r.file.metadata || {};
    window.ipcRenderer.invoke('stats:add-play', {
      path: r.file.path, startedAt: r.startedAt, listenedMs: r.listened * 1000, durationMs: (m.duration || 0) * 1000,
      title: m.title || r.file.name, artist: m.artist, album: m.album, quality: qualityOf(r.file).tier,
    }).catch(() => {});
  };
  // counted on every position report, and when the track or play/pause changes
  const listenStep = (currentTime) => {
    const { currentFile, isPlaying } = nowRef.current;
    const r = listenRef.current;
    const path = currentFile?.path || null;
    if (path !== r.path) {
      flushListen();
      listenRef.current = { path, file: currentFile, listened: 0, last: currentTime, startedAt: Date.now() };
      return;
    }
    if (!path) return;
    const d = currentTime - r.last;
    if (isPlaying && d > 0 && d < 3) r.listened += d; // normal progress; seeks don't count as listening
    else if (d < -5 && currentTime < 3 && r.listened > 0) { // the same track started over (repeat one)
      flushListen();
      listenRef.current = { path, file: currentFile, listened: 0, last: currentTime, startedAt: Date.now() };
      return;
    }
    r.last = currentTime;
    r.file = currentFile;
  };
  const listenStepRef = useRef(listenStep);
  listenStepRef.current = listenStep;
  useEffect(() => { listenStep(playClock.get()); }, [currentFile, isPlaying]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => playClock.subscribe((time) => listenStepRef.current(time)), []);
  useEffect(() => {
    const onUnload = () => flushListen();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep currentFileRef in sync with currentFile
  useEffect(() => {
    currentFileRef.current = currentFile;
  }, [currentFile]);


  // Expose global function to open EQ
  useEffect(() => {
    window.openEqSettings = () => {
      setCurrentView('settings');
      // Wait a tick for SettingsView to render, but it doesn't support active tab routing easily, so we just set currentView to 'eq-settings'
      setCurrentView('eq-settings');
    };
    return () => { delete window.openEqSettings; };
  }, []);

  // Load keyboard shortcuts from settings
  useEffect(() => {
    const loadShortcuts = async () => {
      const settings = await window.ipcRenderer.invoke('load-store', 'settings');
      if (settings && settings.keyboardShortcuts) {
        setKeyboardShortcuts(s => ({ ...s, ...settings.keyboardShortcuts })); // a shortcut added later keeps its default
      }
    };
    loadShortcuts();
  }, []);

  // Folder watcher (main process reads the folders from Settings); restart when the list changes
  useEffect(() => {
    const key = JSON.stringify(musicFolderList);
    if (previousFoldersRef.current === key) return undefined;
    previousFoldersRef.current = key;
    if (musicFolderList.length) window.ipcRenderer.invoke('start-watching');
    else window.ipcRenderer.invoke('stop-watching');
    return undefined;
  }, [musicFolderList]);


  // Global keyboard shortcuts; the handlers live in a ref so the listener is registered once
  const keyActionsRef = useRef({});
  useEffect(() => {
    const REPEATABLE = new Set(['volumeUp', 'volumeDown', 'seekForward', 'seekBackward']);
    let handledSpace = false;
    const comboOf = (e) => {
      const keys = [];
      if (e.ctrlKey) keys.push('Ctrl');
      if (e.shiftKey) keys.push('Shift');
      if (e.altKey) keys.push('Alt');
      let keyName = e.key === ' ' ? 'Space' : e.key;
      if (keyName.length === 1) keyName = keyName.toUpperCase();
      keys.push(keyName);
      return keys.join('+');
    };
    const handleKeyDown = (e) => {
      const t = e.target;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable) return;
      if (t.closest?.('.key-btn.listening, [role="dialog"]')) return; // recording a new shortcut / dialog open
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
      const combo = comboOf(e);
      const action = Object.keys(keyboardShortcuts).find(k => keyboardShortcuts[k] === combo);
      const fn = action && keyActionsRef.current[action];
      if (!fn) return;
      e.preventDefault();
      if (e.repeat && !REPEATABLE.has(action)) return;
      // a focused button would also "click" on Space; swallow that
      if (e.key === ' ') handledSpace = true;
      fn();
    };
    const handleKeyUp = (e) => {
      if (e.key === ' ' && handledSpace) { e.preventDefault(); handledSpace = false; }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp, true);
    };
  }, [keyboardShortcuts]);

  const showToast = (msg, type = 'success') => {
    // Clear any existing toast timeout
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current);
    }

    setToastMessage(msg);
    setToastType(type);

    // Set new timeout and store its ID
    toastTimeoutRef.current = setTimeout(() => {
      setToastMessage('');
      setToastType('success');
      toastTimeoutRef.current = null;
    }, 3000);
  };
  showToastRef.current = showToast;

  useEffect(() => {
    // Skip Telegram auth check - app now works without mandatory Telegram login
    // TeleCloud Sync is now optional via Settings
    setIsAuthenticated(true);
    setIsCheckingAuth(false);
  }, []);

  // The time ticker is now fully event-driven by the 'time-pos' event from player.js
  // The polling useEffect hook has been removed.

  // 🛡️ OPTIMIZATION: Load settings only once on authentication (not on every render)
  useEffect(() => {
    if (!isAuthenticated) return;

    const ipcRenderer = window.ipcRenderer;
    ipcRenderer.invoke('load-store', 'settings').then(settings => {
      if (settings?.disabledDevices) {
        setDisabledDevices(settings.disabledDevices);
      }
      if (settings?.musicFolderList) {
        setMusicFolderList(settings.musicFolderList);
      }
    });
  }, [isAuthenticated]); // Only run when authentication changes

  useEffect(() => {
    if (!isAuthenticated) return undefined;
    const on = (e, list) => applyDevicesRef.current?.(list);
    ipcOn(window.ipcRenderer, 'player:devices', on);
    return () => ipcOff(window.ipcRenderer, 'player:devices', on);
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) return undefined;
    const ipcRenderer = window.ipcRenderer;
    ipcRenderer.invoke('get-audio-devices').then(devs => {
      setDevices(devs || []);
      const saved = readPref('tc-device');
      if (saved && saved !== '-1' && (devs || []).some(d => d.id === saved)) handleDeviceChangeRef.current?.(saved);
      else if (saved && saved !== '-1') { lostDeviceRef.current = saved; setSelectedDevice('-1'); } // not plugged in: back to it when it is
    });

    ipcRenderer.invoke('load-library').then(async (savedFiles) => {
      setMusicFiles(savedFiles || []);
      setLibraryReady(true);
      // Files added or removed while the app was closed show up without pressing Refresh
      const res = await ipcRenderer.invoke('library:sync', { mode: 'refresh', silent: true });
      if (res && !res.busy) {
        if (res.files) setMusicFiles(res.files);
        if (res.added || res.removed) {
          const parts = [];
          if (res.added) parts.push(t('{added} new {added|track|tracks}', { added: res.added }));
          if (res.removed) parts.push(t('{removed} removed', { removed: res.removed }));
          showToast(t('Library updated: {parts}', { parts: parts.join(', ') }), 'info');
        }
        if (res.unavailable?.length) {
          showToast(t('Music folder not reachable: {unavailable}. Its tracks are kept until it is back.', { unavailable: res.unavailable.join(', ') }), 'info');
        }
      }
    });
    ipcRenderer.invoke('load-store', 'favorites').then(data => setFavorites(Array.isArray(data) ? data : []));
    ipcRenderer.invoke('load-store', 'recent').then(data => setRecentPlayed(Array.isArray(data) ? data : []));
    ipcRenderer.invoke('load-store', 'playlists').then(data => setPlaylists(Array.isArray(data) ? data : []));

    const onTime = (event, position) => setCurrentTime(position);
    const onEnded = () => handleTrackEndedRef.current?.();
    const onAdvanced = (event, info) => playerEventsRef.current.advanced?.(info);
    const onState = (event, st) => playerEventsRef.current.state?.(st);
    const onError = (event, err) => playerEventsRef.current.error?.(err);
    const onAudioOut = (event, out) => setAudioOut(out);
    const onDsd = (event, info) => setDsdInfo(info?.mode ? info : null);
    const onOutput = (event, info) => setOutputInfo(info || null);
    ipcOn(ipcRenderer, 'player:output', onOutput);
    const onDsdNotice = (event, text) => showToastRef.current?.(text, 'info');
    ipcOn(ipcRenderer, 'player:dsd', onDsd);
    ipcOn(ipcRenderer, 'player:dsd-notice', onDsdNotice);
    ipcOn(ipcRenderer, 'time-pos', onTime);
    ipcOn(ipcRenderer, 'track-ended', onEnded);
    ipcOn(ipcRenderer, 'player:advanced', onAdvanced);
    ipcOn(ipcRenderer, 'player:state', onState);
    ipcOn(ipcRenderer, 'playback-error', onError);
    ipcOn(ipcRenderer, 'player:audio-out', onAudioOut);
    return () => {
      ['time-pos', 'track-ended', 'player:advanced', 'player:state', 'playback-error', 'player:audio-out']
        .forEach(ch => ipcRenderer.removeAllListeners(ch));
    };
  }, [isAuthenticated]);

  // Separated effect for scan progress to avoid re-registering other listeners
  useEffect(() => {
    if (!isAuthenticated) return;
    const ipcRenderer = window.ipcRenderer;

    const handleScanProgress = (event, progress) => {
      const type = progress.mode === 'full' ? 'scanning' : 'refreshing';
      if (progress.stage === 'complete') {
        setScanProgress({ type, status: 'done', message: progress.message });
        setTimeout(() => setScanProgress(null), 3500);
      } else {
        setScanProgress({ type, status: 'inProgress', message: progress.message, current: progress.current, total: progress.total });
      }
    };

    // Scanned tracks arrive in batches; merge them so the library fills in during the scan
    const handlePartial = (event, { files = [], removed = [], summary }) => {
      if (summary) {
        const parts = [];
        if (summary.added) parts.push(t('{added} new {added2|track|tracks}', { added: summary.added.toLocaleString(), added2: summary.added }));
        if (summary.removed) parts.push(t('{removed} removed', { removed: summary.removed.toLocaleString() }));
        if (parts.length) showToast(t('Library updated: {parts}', { parts: parts.join(', ') }), 'info');
        return;
      }
      if (!files.length && !removed.length) return;
      if (removed.length) playerEventsRef.current.removed?.(new Set(removed));
      setMusicFiles(prev => {
        const gone = new Set(removed);
        const incoming = new Map(files.map(f => [f.path, f]));
        const next = [];
        for (const f of prev) {
          if (gone.has(f.path)) continue;
          if (incoming.has(f.path)) { next.push(incoming.get(f.path)); incoming.delete(f.path); } else next.push(f);
        }
        for (const f of incoming.values()) next.push(f);
        return next;
      });
    };

    ipcOn(ipcRenderer, 'scan-progress', handleScanProgress);
    ipcOn(ipcRenderer, 'library:partial', handlePartial);
    return () => {
      ipcRenderer.removeAllListeners('scan-progress');
      ipcRenderer.removeAllListeners('library:partial');
    };
  }, [isAuthenticated]);

  // Filter recentPlayed to only include files that exist in current library
  useEffect(() => {
    if (isAuthenticated && libraryReady && recentPlayed.length > 0) {
      const validPaths = new Set(musicFiles.map(f => f.path));
      const filteredRecent = recentPlayed.filter(f => f && f.path && validPaths.has(f.path));

      if (filteredRecent.length !== recentPlayed.length) {
        // Clean up stale/invalid paths from recentPlayed
        setRecentPlayed(filteredRecent);
        window.ipcRenderer.invoke('save-store', 'recent', filteredRecent);
        console.log(`[Recent] Cleaned up ${recentPlayed.length - filteredRecent.length} invalid file(s)`);
      }
    }
  }, [musicFiles.length, recentPlayed.length, isAuthenticated, libraryReady]); // Run when either changes

  const handleRefreshFolder = async (isFullScan = false) => {
    if (isScanningRef.current) {
      showToast(t('A scan is already running…'), 'info');
      return;
    }
    isScanningRef.current = true;
    const type = isFullScan ? 'scanning' : 'refreshing';
    setScanProgress({ type, status: 'inProgress', message: isFullScan ? t('Re-reading every file…') : t('Looking for changes…') });
    try {
      const res = await window.ipcRenderer.invoke('library:sync', { mode: isFullScan ? 'full' : 'refresh' });
      if (res?.busy) {
        setScanProgress(null);
        showToast(t('A scan is already running…'), 'info');
        return;
      }
      if (res.files) setMusicFiles(res.files);
    } catch (err) {
      console.error(err);
      setScanProgress({ type, status: 'done', message: t('Scan failed: {message}', { message: err.message }) });
      setTimeout(() => setScanProgress(null), 4000);
    } finally {
      isScanningRef.current = false;
    }
  };

  const handleToggleFavorite = (file) => {
    let newFavs;
    if (favorites.some(f => f.path === file.path)) {
      newFavs = favorites.filter(f => f.path !== file.path);
      showToast(t('Removed from favorites'));
    } else {
      newFavs = [...favorites, file];
      showToast(t('Added to favorites'));
    }
    setFavorites(newFavs);
    window.ipcRenderer.invoke('save-store', 'favorites', newFavs);
  };

  // One track, or several (an album, a selection): the second argument is the full list
  const handleAddPlaylist = (file, files) => {
    if (!playlists.some(p => !p.smart)) {
      showToast(t('Please create a playlist first in the Playlists tab.'));
      return;
    }
    setPlaylistModalData(files && files.length ? files : [file]);
  };

  const confirmAddPlaylist = (playlistId, files) => {
    const target = playlists.find(p => p.id === playlistId);
    const fresh = target ? files.filter(f => !target.songs.some(s => s.path === f.path)) : [];
    if (fresh.length) {
      const newPlaylists = playlists.map(p => (p.id === target.id ? { ...p, songs: [...p.songs, ...fresh] } : p));
      setPlaylists(newPlaylists);
      window.ipcRenderer.invoke('save-store', 'playlists', newPlaylists);
      showToast(fresh.length === 1 ? t('Added to playlist: {name}', { name: target.name }) : t('Added {length} tracks to {name}', { length: fresh.length, name: target.name }));
    } else {
      showToast(files.length === 1 ? t('Song is already in the playlist.') : t('All of them are already in the playlist.'));
    }
    setPlaylistModalData(null);
  };

  // Delete tracks from the TeleCloud storage that holds them (the rest of the storage stays)
  const handleRemoveFromCloud = async (files) => {
    const inCloud = files.filter(f => f.telegram_message_id);
    if (!inCloud.length) return;
    const names = [...new Set(inCloud.map(f => storages.find(s => String(s.peerId) === String(f.telegram_channel_id))?.title || 'TeleCloud'))];
    const cloudOnly = inCloud.filter(f => (f.storage_type || 'local') === 'cloud' || f.path.startsWith('tc://')).length;
    const what = inCloud.length === 1 ? `“${inCloud[0].metadata?.title || inCloud[0].name}”` : t('{length} tracks', { length: inCloud.length });
    const ok = await confirmDialog({
      title: t('Remove {what} from TeleCloud?', { what }),
      message: t('Deleted from {names} on Telegram. Other tracks there stay.', { names: names.join(', ') })
        + (inCloud.length - cloudOnly ? t('\n{value} with a file on this computer stay in your library as local tracks.', { value: inCloud.length - cloudOnly }) : '')
        + (cloudOnly ? t('\n{cloudOnly} exist only in TeleCloud: they leave your library for good.', { cloudOnly }) : ''),
      confirmLabel: t('Remove from TeleCloud'),
      danger: true,
    });
    if (!ok) return;
    const r = await window.ipcRenderer.invoke('telecloud-sync:remove-from-cloud', { paths: inCloud.map(f => f.path) });
    if (!r?.success) { showToast(t('Could not remove: {value}', { value: r?.error || t('unknown error') }), 'error'); return; }
    showToast(t('Removed {deleted|# track|# tracks} from TeleCloud', { deleted: r.deleted }), 'info');
    refreshStorages();
  };

  // Each playMusic call gets a number; a slower earlier call (e.g. a cloud download) must not
  // start playing or overwrite the state after the user already picked another track
  const playTokenRef = useRef(0);
  const streamUrlsRef = useRef(new Map()); // stream URL -> library path (to follow gapless advances)
  const [stream, setStream] = useState(null); // download state of the cloud track that is playing
  useEffect(() => {
    const onStream = (e, p) => {
      setStream(cur => {
        if (!cur || cur.path !== p.path) return cur;
        if (p.error) return { ...cur, error: p.error };
        return { ...cur, ranges: p.ranges || cur.ranges, speed: p.speed ?? cur.speed, complete: !!p.complete };
      });
      if (p.error && currentFileRef.current?.path === p.path) showToast(t('TeleCloud: {error}', { error: p.error }), 'error');
    };
    ipcOn(window.ipcRenderer, 'telecloud-sync:stream', onStream);
    return () => ipcOff(window.ipcRenderer, 'telecloud-sync:stream', onStream);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const playMusic = async (file, index, contextList = null, { keepQueue = false, startPaused = false } = {}) => {
    const token = ++playTokenRef.current;
    try {
      let listToPlay = contextList || musicFiles;
      let indexToPlay = index;
      if (!keepQueue && skipDuplicates) {
        // the same album in two folders plays once (the track you clicked stays the one that plays)
        const unique = dedupeTracks(listToPlay, file.path);
        if (unique !== listToPlay) { listToPlay = unique; indexToPlay = unique.findIndex(f => f.path === file.path); }
      }
      if (!keepQueue) {
        // a queue of your own: albums can come round again. Only one that is a whole album goes on to
        // another; a playlist, Library or search results stop at their end
        const whole = albumAtEnd(listToPlay, musicFiles);
        continuedRef.current = { from: null, played: new Set(), album: !!whole && listToPlay.every(f => albumIndex(musicFiles).byPath.get(f.path) === whole) };
        unshuffledQueueRef.current = listToPlay;
        if (isShuffle) {
          // Shuffle once: the chosen track first, the rest in random order (no repeats)
          listToPlay = [file, ...shuffleArray(listToPlay.filter(f => f.path !== file.path))];
          indexToPlay = 0;
        }
      }
      const ipcRenderer = window.ipcRenderer;
      let filePath = null; // Don't pre-initialize with file.path - must explicitly set valid path

      // Local file first; otherwise the TeleCloud copy: the cached file, or a stream that starts
      // right away and fills the cache as it plays
      const storageType = file.storage_type || 'local';
      let streaming = false;
      let fromCloudCache = false;
      if (storageType !== 'cloud' && !file.path.startsWith('tc://') && await ipcRenderer.invoke('check-file-exists', file.path)) {
        filePath = file.path;
      } else {
        // the library row in the database knows best whether a TeleCloud copy exists
        const res = await ipcRenderer.invoke('telecloud-sync:stream-track', file.path);
        if (!res?.success) throw new Error(/not in TeleCloud/.test(res?.error || '') ? t('This file is missing and has no TeleCloud copy') : (res?.error || t('Could not reach TeleCloud')));
        filePath = res.path;
        streaming = res.streaming;
        fromCloudCache = !res.streaming;
        if (streaming) streamUrlsRef.current.set(res.path, file.path);
      }

      // --- Validate we have a valid path before playing ---
      if (!filePath) {
        throw new Error(t('Could not determine file path - file not available locally, in cache, or on cloud'));
      }

      if (token !== playTokenRef.current) return;
      setStream(streaming ? { path: file.path, ranges: [], speed: 0 } : fromCloudCache ? { path: file.path, ranges: [], complete: true } : null);
      // --- Play with MPV (works for local files and URLs) ---
      await ipcRenderer.invoke('play-audio', { filePath, deviceId: selectedDevice, startPaused });
      if (token !== playTokenRef.current) return;

      // Volume for exclusive vs software
      if (selectedDevice !== '-1') {
        ipcRenderer.invoke('set-volume', 100);
      } else {
        ipcRenderer.invoke('set-volume', volume);
      }

      setCurrentFile(file);
      setPlayQueue(listToPlay);
      setCurrentIndex(indexToPlay);
      setIsPlaying(!startPaused);
      setCurrentTime(0);
      addToRecent(file);
    } catch (err) {
      console.error(err);
      if (token === playTokenRef.current) {
        showToast(t('Playback error: {message}', { message: err.message }), 'error');
        // remotes see it too (a cloud track that can't be streamed right now, a missing file)
        setRemoteNotice({ text: t('Couldn\'t play {value}: {message}', { value: file.metadata?.title || file.name, message: err.message }), at: Date.now() });
      }
    }
  };

  const addToRecent = (file) => {
    setRecentPlayed(prev => {
      const next = [file, ...prev.filter(f => f.path !== file.path)].slice(0, 50);
      window.ipcRenderer.invoke('save-store', 'recent', next);
      return next;
    });
  };

  // Flip the button right away; mpv's own pause event confirms (or corrects) it
  const handleTogglePlay = () => {
    if (!currentFile) return;
    const pause = isPlaying;
    setIsPlaying(!pause);
    window.ipcRenderer.invoke('pause-audio', pause, { fade: !signalRef.current?.bitPerfect });
    if (pause && sleepRef.current) cancelSleep('paused');
  };

  // ---- Sleep timer: in N minutes, at the end of this track, after N tracks, at the end of the album.
  // The last ~10 seconds fade out; a track-based stop leaves the next track ready, paused.
  const [sleep, setSleepState] = useState(null);
  const sleepRef = useRef(null);
  sleepRef.current = sleep;
  const signalRef = useRef(null);
  const SLEEP_FADE = 10;
  const albumKeyOf = (f) => (f ? albumIndex(musicFiles).byPath.get(f.path)?.key || null : null);
  const setSleep = (opt) => {
    if (!opt) { cancelSleep(); return; }
    let next = null;
    if (opt.minutes) next = { kind: 'time', endsAt: Date.now() + opt.minutes * 60000, minutes: opt.minutes };
    else if (opt.kind === 'track' && currentFile) next = { kind: 'track', path: currentFile.path };
    else if (opt.kind === 'album' && currentFile) next = { kind: 'album', key: albumKeyOf(currentFile) };
    else if (opt.kind === 'tracks' && currentFile) next = { kind: 'tracks', left: Math.max(1, Math.min(50, opt.count || 1)), path: currentFile.path };
    if (!next) return;
    window.ipcRenderer.invoke('player:fade-cancel').catch(() => {});
    sleepFading.current = false;
    setSleepState(next);
  };
  const sleepFading = useRef(false);
  const cancelSleep = (why) => {
    if (!sleepRef.current) return;
    sleepFading.current = false;
    window.ipcRenderer.invoke('player:fade-cancel').catch(() => {});
    setSleepState(null);
    if (why === 'paused') showToast(t('Sleep timer cancelled'), 'info');
  };
  // after N tracks: count each new track
  useEffect(() => {
    if (sleep?.kind !== 'tracks' || !currentFile || currentFile.path === sleep.path) return;
    setSleepState(x => (x?.kind === 'tracks' ? { ...x, left: Math.max(1, x.left - 1), path: currentFile.path } : x));
  }, [currentFile?.path]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Does the music stop when this track ends? */
  const sleepStopsAfterThis = (() => {
    if (!sleep || !currentFile) return false;
    if (sleep.kind === 'track') return sleep.path === currentFile.path;
    if (sleep.kind === 'tracks') return sleep.left <= 1;
    if (sleep.kind === 'album') {
      const nextIdx = currentIndex + 1 < playQueue.length ? currentIndex + 1 : -1;
      return albumKeyOf(currentFile) !== sleep.key || nextIdx < 0 || albumKeyOf(playQueue[nextIdx]) !== sleep.key;
    }
    return false;
  })();
  /** The timer is done: paused, with the next track ready when the stop was at the end of one */
  const finishSleep = (atTrackEnd) => {
    sleepFading.current = false;
    setSleepState(null);
    setIsPlaying(false);
    if (atTrackEnd) {
      const idx = currentIndex + 1 < playQueue.length ? currentIndex + 1 : (loopMode === 'all' && playQueue.length ? 0 : -1);
      if (idx >= 0) playMusic(playQueue[idx], idx, playQueue, { keepQueue: true, startPaused: true });
      else { window.ipcRenderer.invoke('stop-audio'); setCurrentTime(0); }
    }
    console.log('[Sleep] Timer done: music paused');
  };
  const startSleepFade = (seconds, atTrackEnd) => {
    if (sleepFading.current) return;
    sleepFading.current = true;
    window.ipcRenderer.invoke('player:fade-out', seconds).then((r) => {
      if (!sleepFading.current) return;
      if (r?.done) finishSleep(atTrackEnd);
      else { sleepFading.current = false; setSleepState(null); showToast(t('Sleep timer cancelled'), 'info'); }
    }).catch(() => { sleepFading.current = false; });
  };
  // in N minutes: fade over the last 10 seconds
  const [sleepNow, setSleepNow] = useState(Date.now());
  useEffect(() => {
    if (sleep?.kind !== 'time') return undefined;
    const id = setInterval(() => {
      const left = sleepRef.current?.endsAt - Date.now();
      setSleepNow(Date.now());
      if (!(left > 0) || !isPlayingRef.current) {
        if (!(left > 0)) { if (!sleepFading.current) finishSleep(false); }
        return;
      }
      if (left <= SLEEP_FADE * 1000) startSleepFade(left / 1000, false);
    }, 500);
    return () => clearInterval(id);
  }, [sleep?.kind, sleep?.endsAt]); // eslint-disable-line react-hooks/exhaustive-deps
  // at the end of a track: fade over its last 10 seconds
  const sleepEndRef = useRef(null);
  sleepEndRef.current = (currentTime) => {
    if (!sleepStopsAfterThis || !isPlaying) return;
    const dur = currentFile?.metadata?.duration || 0;
    if (dur > 0 && dur - currentTime <= SLEEP_FADE && dur - currentTime > 0.2) startSleepFade(dur - currentTime, true);
  };
  useEffect(() => { sleepEndRef.current(playClock.get()); }, [sleepStopsAfterThis, isPlaying]);
  useEffect(() => playClock.subscribe((time) => sleepEndRef.current(time)), []);
  const isPlayingRef = useRef(false);
  isPlayingRef.current = isPlaying;
  const sleepLabel = !sleep ? null
    : sleep.kind === 'time' ? (() => { const sec = Math.max(0, Math.round((sleep.endsAt - sleepNow) / 1000)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; })()
      : sleep.kind === 'track' ? t('End of track')
        : sleep.kind === 'album' ? t('End of album')
          : t('{left|# track|# tracks}', { left: sleep.left });
  // the tray and the remotes show it too
  useEffect(() => { window.ipcRenderer.invoke('sleep:set', sleep ? { label: sleepLabel, kind: sleep.kind } : null).catch(() => {}); }, [sleep, sleep && sleepLabel]); // eslint-disable-line react-hooks/exhaustive-deps

  // Index that follows `idx` in the queue, or -1 at the end (loop "all" wraps around)
  const followingIndex = (idx) => {
    if (!playQueue.length) return -1;
    if (idx + 1 < playQueue.length) return idx + 1;
    return loopMode === 'all' ? 0 : -1;
  };

  const handleNext = () => {
    const idx = followingIndex(currentIndex);
    if (idx < 0) {
      window.ipcRenderer.invoke('stop-audio');
      setIsPlaying(false);
      setCurrentTime(0);
      return;
    }
    playMusic(playQueue[idx], idx, playQueue, { keepQueue: true });
  };

  const handlePrev = () => {
    if (!playQueue.length) return;
    // Like most players: first press restarts the track, a quick second press goes back
    if (playClock.get() > 3) { handleSeek(0); return; }
    let idx = currentIndex - 1;
    if (idx < 0) idx = loopMode === 'all' ? playQueue.length - 1 : 0;
    playMusic(playQueue[idx], idx, playQueue, { keepQueue: true });
  };

  // Only reached when mpv had nothing queued (e.g. the next track is cloud-only)
  const handleTrackEnded = () => {
    if (sleepStopsAfterThis) { finishSleep(true); return; }
    if (loopMode === 'one' && currentFile) playMusic(currentFile, currentIndex, playQueue, { keepQueue: true });
    else handleNext();
  };
  handleTrackEndedRef.current = handleTrackEnded;

  const handleToggleShuffle = () => {
    if (!isShuffle) {
      unshuffledQueueRef.current = playQueue;
      if (currentFile && playQueue.length > 1) {
        setPlayQueue([currentFile, ...shuffleArray(playQueue.filter(f => f.path !== currentFile.path))]);
        setCurrentIndex(0);
      }
    } else {
      const original = unshuffledQueueRef.current || playQueue;
      const idx = currentFile ? original.findIndex(f => f.path === currentFile.path) : -1;
      setPlayQueue(original);
      setCurrentIndex(idx >= 0 ? idx : 0);
    }
    setIsShuffle(s => !s);
  };

  // The last track of a whole album has started: put the next album behind it, now, so it shows in
  // Up next and mpv can load its first track ahead (no gap). Once for each track, so taking it out stays out.
  useEffect(() => {
    if (!autoContinue || !currentFile || loopMode !== 'none' || currentIndex !== playQueue.length - 1) return;
    if (!continuedRef.current.album || continuedRef.current.from === currentFile.path) return;
    const album = albumAtEnd(playQueue, musicFiles);
    if (!album) return;
    continuedRef.current.from = currentFile.path;
    continuedRef.current.played.add(album.key);
    let sortBy = 'name';
    try { sortBy = localStorage.getItem('view:albums:sort') || 'name'; } catch { /* the default order */ }
    const next = nextAlbum(album, musicFiles, { sortBy, played: continuedRef.current.played });
    if (!next) return;
    continuedRef.current.played.add(next.key);
    let list = sortAlbumTracks(skipDuplicates ? dedupeTracks(next.songs) : next.songs);
    if (isShuffle) list = shuffleArray(list);
    setPlayQueue(q => [...q, ...list]);
    if (unshuffledQueueRef.current) unshuffledQueueRef.current = [...unshuffledQueueRef.current, ...list];
    showToast(t('Up next: {name} · {artist}', { name: next.name, artist: next.artist }), 'info');
  }, [autoContinue, currentFile?.path, currentIndex, playQueue.length, loopMode, musicFiles]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tell mpv which file comes next so the switch is gapless. A cloud-only track is opened as a
  // stream now, which also starts downloading it ahead of time.
  const upcomingFile = !currentFile || sleepStopsAfterThis ? null
    : loopMode === 'one' ? currentFile
    : (followingIndex(currentIndex) >= 0 ? playQueue[followingIndex(currentIndex)] : null);
  const upcomingIsCloud = !!upcomingFile && ((upcomingFile.storage_type || 'local') === 'cloud' || upcomingFile.path.startsWith('tc://'));
  const upcomingPath = upcomingFile ? (upcomingIsCloud ? upcomingFile.cache_path || null : upcomingFile.path) : null;
  useEffect(() => {
    if (!currentFile) return undefined;
    let cancelled = false;
    (async () => {
      let next = upcomingPath || null;
      if (upcomingIsCloud && upcomingFile?.telegram_message_id) {
        const res = await window.ipcRenderer.invoke('telecloud-sync:stream-track', upcomingFile.path);
        if (res?.success) { next = res.path; if (res.streaming) streamUrlsRef.current.set(res.path, upcomingFile.path); }
      }
      if (!cancelled) window.ipcRenderer.invoke('player:set-next', next);
    })();
    return () => { cancelled = true; };
  }, [currentFile?.path, upcomingFile?.path, upcomingPath, advanceTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Player events need the latest state; keep the handlers in a ref
  playerEventsRef.current = {
    advanced: (info) => {
      setAdvanceTick(t => t + 1);
      if (loopMode === 'one') { setCurrentTime(0); return; }
      // Follow the file mpv actually moved to; the queue may have changed after it was preloaded
      const playable = (f) => ((f.storage_type || 'local') !== 'cloud' ? f.path : f.cache_path);
      const streamed = info?.path && streamUrlsRef.current.get(info.path);
      const matches = (f) => (streamed ? f.path === streamed : playable(f) === info?.path);
      const expected = followingIndex(currentIndex);
      let idx = expected >= 0 && matches(playQueue[expected]) ? expected : -1;
      if (idx < 0 && info?.path) idx = playQueue.findIndex(matches);
      if (idx < 0) idx = expected;
      if (idx < 0) return;
      const file = playQueue[idx];
      setStream(streamed ? { path: file.path, ranges: [], speed: 0 } : null);
      setCurrentIndex(idx);
      setCurrentFile(file);
      setCurrentTime(0);
      setIsPlaying(true);
      addToRecent(file);
    },
    // Tracks deleted on disk: stop if it is the one playing, and take them out of the queue
    removed: (gone) => {
      // these rows left the library (file deleted, or a cloud-only track removed from TeleCloud)
      if (currentFile && gone.has(currentFile.path)) {
        window.ipcRenderer.invoke('stop-audio');
        setIsPlaying(false);
        setCurrentFile(null);
        setCurrentTime(0);
      }
      if (!playQueue.some(f => gone.has(f.path))) return;
      const keep = (f) => !gone.has(f.path);
      const next = playQueue.filter(keep);
      setPlayQueue(next);
      if (currentFile && keep(currentFile)) setCurrentIndex(next.findIndex(f => f.path === currentFile.path));
      if (unshuffledQueueRef.current) unshuffledQueueRef.current = unshuffledQueueRef.current.filter(keep);
    },
    // mpv reports pause=false while idle at startup; nothing is playing without a track
    state: ({ paused, stopped }) => setIsPlaying(!paused && !stopped && !!currentFile),
    error: ({ error }) => {
      setIsPlaying(false);
      showToast(t('Playback error: {error}', { error }), 'error');
    },
  };

  const handleVolumeChange = (newVol) => {
    if (selectedDevice !== '-1') return; // Locked at 100% in exclusive mode
    const v = Math.max(0, Math.min(100, Math.round(newVol)));
    if (isMuted) setMuted(false);
    setVolume(v);
    writePref('tc-volume', String(v));
    window.ipcRenderer.invoke('set-volume', v);
  };

  // Mute is mpv's own switch: works in exclusive mode too, and the volume level is kept
  const setMuted = (on) => {
    setIsMuted(on);
    window.ipcRenderer.invoke('set-mute', on);
  };
  const handleToggleMute = () => setMuted(!isMuted);

  const handleToggleLoop = () => {
    if (loopMode === 'none') setLoopMode('all');
    else if (loopMode === 'all') setLoopMode('one');
    else setLoopMode('none');
  };

  const handleDeviceChange = async (deviceId) => {
    lostDeviceRef.current = null;
    const res = await window.ipcRenderer.invoke('set-audio-device', deviceId);
    if (res && res.success === false) {
      showToast(t('Could not switch output: {error}', { error: res.error }), 'error');
      return;
    }
    setSelectedDevice(deviceId);
    writePref('tc-device', deviceId);
    if (deviceId === '-1') window.ipcRenderer.invoke('set-volume', volume);
  };
  handleDeviceChangeRef.current = handleDeviceChange;

  // Outputs come and go: Bluetooth turned off, a DAC unplugged. Playback moves to System default and
  // comes back when that output does.
  applyDevicesRef.current = async (list) => {
    if (!Array.isArray(list)) return;
    const has = (id) => list.some(d => (d.deviceId || d.id) === id);
    const label = (d) => (d?.name || t('That output')).replace(/ \(WASAPI\)$/, '');
    const was = devices;
    setDevices(list);
    if (selectedDevice !== '-1' && !has(selectedDevice)) {
      const gone = selectedDevice;
      await handleDeviceChange('-1');
      lostDeviceRef.current = gone;
      writePref('tc-device', gone); // still the one to use when it is there at the next start
      showToast(t('{label} is gone. Playing through System default.', { label: label(was.find(d => (d.deviceId || d.id) === gone)) }), 'info');
    } else if (selectedDevice === '-1' && lostDeviceRef.current && has(lostDeviceRef.current)) {
      const back = list.find(d => (d.deviceId || d.id) === lostDeviceRef.current);
      await handleDeviceChange(lostDeviceRef.current);
      showToast(t('{label} is back.', { label: label(back) }), 'info');
    }
  };

  const handleSeek = (timePos) => {
    const t = Math.max(0, Math.min(timePos, currentFile?.metadata?.duration || timePos));
    setCurrentTime(t);
    window.ipcRenderer.invoke('seek-audio', t);
  };

  keyActionsRef.current = {
    playPause: handleTogglePlay,
    next: handleNext,
    previous: () => { if (playClock.get() > 3) handleSeek(0); else handlePrev(); },
    volumeUp: () => (selectedDevice !== '-1' ? showToast(t('Volume stays at 100% in exclusive mode (bit-perfect). Use Mute or your DAC.'), 'info') : handleVolumeChange(volume + 5)),
    volumeDown: () => (selectedDevice !== '-1' ? showToast(t('Volume stays at 100% in exclusive mode (bit-perfect). Use Mute or your DAC.'), 'info') : handleVolumeChange(volume - 5)),
    seekForward: () => currentFile && handleSeek(playClock.get() + 5),
    seekBackward: () => currentFile && handleSeek(playClock.get() - 5),
    toggleMute: handleToggleMute,
    togglePanel: () => setRightHidden(h => !h),
  };

  const handleDeleteSong = async (file, skipConfirm = false) => {
    if (skipConfirm || await confirmDialog({
      title: t('Delete this track?'),
      message: t('"{value}" will be removed from your library and the file is moved to the Recycle Bin.', { value: file.metadata?.title || file.name }),
      confirmLabel: t('Delete track'),
      danger: true,
    })) {
      const ipcRenderer = window.ipcRenderer;
      const result = await ipcRenderer.invoke('delete-song', file);
      if (result?.success) {
        if (currentFileRef.current?.path === file.path) {
          ipcRenderer.invoke('stop-audio');
          setIsPlaying(false);
          setCurrentFile(null);
        }
        // Remove from library
        setMusicFiles(prev => prev.filter(f => f.path !== file.path));

        // Remove from favorites if present
        setFavorites(prev => {
          const updated = prev.filter(f => f.path !== file.path);
          if (updated.length !== prev.length) {
            ipcRenderer.invoke('save-store', 'favorites', updated);
          }
          return updated;
        });

        // Remove from all playlists if present
        setPlaylists(prev => {
          const updated = prev.map(playlist => ({
            ...playlist,
            songs: playlist.songs.filter(s => s.path !== file.path)
          }));
          // Check if any playlist was modified
          if (JSON.stringify(updated) !== JSON.stringify(prev)) {
            ipcRenderer.invoke('save-store', 'playlists', updated);
          }
          return updated;
        });

        if (!skipConfirm) showToast(t('Moved to the Recycle Bin'), 'success');
      } else {
        showToast(t('Could not delete: {value}', { value: result?.error || t('unknown error') }), 'error');
      }
    }
  };

  const handleDeleteAlbum = async (album) => {
    if (await confirmDialog({
      title: t('Delete this album?'),
      message: t('All {length} tracks of "{name}" will be removed from your library and their files moved to the Recycle Bin.', { length: album.songs.length, name: album.name }),
      confirmLabel: t('Delete album'),
      danger: true,
    })) {
      const songsToDelete = [...album.songs]; // copy array
      for (const song of songsToDelete) {
        await handleDeleteSong(song, true);
      }
      setSelectedAlbum(null);
    }
  };

  // Selection bar: several tracks at once
  const handleDeleteMany = async (files) => {
    const local = files.filter(f => (f.storage_type || 'local') !== 'cloud' && !f.path.startsWith('tc://'));
    const cloudOnly = files.length - local.length;
    if (!local.length) { showToast(t('These tracks are only in TeleCloud. Use “Remove from TeleCloud” instead.'), 'info'); return; }
    const ok = await confirmDialog({
      title: t('Delete {value}?', { value: local.length === 1 ? t('this track') : t('{length} tracks', { length: local.length }) }),
      message: t('{length|It is|They are} removed from your library and the {length|file is|files are} moved to the Recycle Bin.', { length: local.length })
        + (cloudOnly ? t('\n{cloudOnly|# track is|# tracks are} only in TeleCloud and {cloudOnly|is|are} skipped.', { cloudOnly }) : ''),
      confirmLabel: local.length === 1 ? t('Delete track') : t('Delete {length} tracks', { length: local.length }),
      danger: true,
    });
    if (!ok) return;
    for (const f of local) await handleDeleteSong(f, true);
    showToast(t('Moved {length|# file|# files} to the Recycle Bin', { length: local.length }), 'success');
  };

  const handleFavoriteMany = (files, add) => {
    const paths = new Set(files.map(f => f.path));
    const have = new Set(favorites.map(f => f.path));
    const newFavs = add ? [...favorites, ...files.filter(f => !have.has(f.path))] : favorites.filter(f => !paths.has(f.path));
    setFavorites(newFavs);
    window.ipcRenderer.invoke('save-store', 'favorites', newFavs);
    showToast(add ? t('Added {length} to favourites', { length: files.length }) : t('Removed {length} from favourites', { length: files.length }));
  };

  // Append to the end of Up next (or just play them when nothing is playing)
  const handleQueueMany = (files) => {
    if (!currentFile || currentIndex < 0) { playMusic(files[0], 0, files); return; }
    const queued = new Set(playQueue.slice(currentIndex).map(f => f.path));
    const fresh = (skipDuplicates ? dedupeTracks(files) : files).filter(f => !queued.has(f.path));
    if (!fresh.length) { showToast(t('Already in the queue')); return; }
    setPlayQueue([...playQueue, ...fresh]);
    showToast(fresh.length === 1 ? t('Added to the queue') : t('Added {length} tracks to the queue', { length: fresh.length }));
  };

  // "Play next": right after the current track, but after what was already put there with Play next while it
  // plays, so tracks added one after another keep that order. Tracks already waiting further down move up.
  const playNextRef = useRef({ key: null, count: 0 }); // key: the track playing, and where it is in the queue
  const handlePlayNextMany = (files) => {
    if (!currentFile || currentIndex < 0) { playMusic(files[0], 0, files); return; }
    const key = `${currentIndex}:${currentFile.path}`;
    const anchor = playNextRef.current.key === key ? playNextRef.current.count : 0;
    const paths = new Set(files.map(f => f.path));
    const upcoming = playQueue.slice(currentIndex + 1);
    const before = upcoming.slice(0, anchor).filter(f => !paths.has(f.path));
    const after = upcoming.slice(anchor).filter(f => !paths.has(f.path));
    const fresh = (skipDuplicates ? dedupeTracks(files) : files).filter(f => f.path !== currentFile.path);
    if (!fresh.length) return;
    setPlayQueue([...playQueue.slice(0, currentIndex + 1), ...before, ...fresh, ...after]);
    playNextRef.current = { key, count: before.length + fresh.length };
    showToast(fresh.length === 1 ? t('Playing next') : t('Playing {length} tracks next', { length: fresh.length }));
  };
  // A track played N times in a row: the one playing now repeats straight after itself; another track goes
  // where Play next would put it
  const handleRepeat = (file, times) => {
    const n = Math.max(2, Math.min(20, Math.round(times) || 2));
    if (!currentFile || currentIndex < 0) {
      const list = Array.from({ length: n }, () => file);
      playMusic(file, 0, list);
      showToast(t('Playing {n} times', { n }));
      return;
    }
    const isCurrent = file.path === currentFile.path;
    const copies = Array.from({ length: isCurrent ? n - 1 : n }, () => file);
    const key = `${currentIndex}:${currentFile.path}`;
    const had = playNextRef.current.key === key ? playNextRef.current.count : 0;
    const anchor = isCurrent ? 0 : had;
    const upcoming = playQueue.slice(currentIndex + 1);
    setPlayQueue([...playQueue.slice(0, currentIndex + 1), ...upcoming.slice(0, anchor), ...copies, ...upcoming.slice(anchor)]);
    playNextRef.current = { key, count: had + copies.length };
    showToast(isCurrent ? t('This track plays {n} times', { n }) : t('Playing next, {n} times', { n }));
  };

  const hasDownloadFolder = async () => {
    const settings = await window.ipcRenderer.invoke('load-store', 'settings');
    if (settings?.downloadFolder) return true;
    await alertDialog({ title: t('Choose a download folder'), message: t('Set a default download location in Settings → Downloads first.'), tone: 'info', icon: 'folder' });
    setCurrentView('settings');
    return false;
  };

  // A whole album: one toast, one track at a time
  const handleDownloadAlbum = async (songs, albumName) => {
    if (!await hasDownloadFolder()) return;
    const ipcRenderer = window.ipcRenderer;
    const toastId = Date.now() + Math.random();
    setDownloadToasts(prev => [...prev, { id: toastId, name: albumName, progress: 0 }]);
    let failed = 0;
    let lastError = '';
    for (const [i, file] of songs.entries()) {
      try {
        if ((file.storage_type || 'local') === 'cloud' || file.path.startsWith('tc://')) {
          const cached = await ipcRenderer.invoke('telecloud-sync:cache-track', file.path);
          if (!cached?.success) throw new Error(cached?.error || t('TeleCloud download failed'));
        }
        const r = await ipcRenderer.invoke('download-song', file);
        if (!r?.success) throw new Error(r?.error || 'unknown error');
        if (r.file) setMusicFiles(prev => prev.map(f => (f.path === (r.replaced || file.path) ? r.file : f)));
      } catch (err) { failed++; lastError = err.message; }
      setDownloadToasts(prev => prev.map(t => (t.id === toastId ? { ...t, progress: Math.round(((i + 1) / songs.length) * 100) } : t)));
    }
    if (failed) showToast(t('{failed} of {length} tracks could not be downloaded: {lastError}', { failed, length: songs.length, lastError }), 'error');
    setTimeout(() => {
      setDownloadToasts(prev => prev.map(t => (t.id === toastId ? { ...t, leaving: true } : t)));
      setTimeout(() => setDownloadToasts(prev => prev.filter(t => t.id !== toastId)), 300);
    }, 2500);
  };

  // Keep offline (albums and playlists): which are kept, and how far the background download is
  const [offlineSets, setOfflineSets] = useState([]);
  const [offlineProgress, setOfflineProgress] = useState(null);
  const loadOffline = () => window.ipcRenderer.invoke('telecloud-sync:offline-list').then(r => { if (r?.success) setOfflineSets(r.sets); }).catch(() => {});
  useEffect(() => {
    if (!isAuthenticated) return undefined;
    loadOffline();
    const on = (e, p) => {
      setOfflineProgress(p);
      if (p.state === 'done') {
        loadOffline();
        setTimeout(() => setOfflineProgress(x => (x?.state === 'done' ? null : x)), 3500);
      }
    };
    ipcOn(window.ipcRenderer, 'telecloud-sync:offline', on);
    return () => ipcOff(window.ipcRenderer, 'telecloud-sync:offline', on);
  }, [isAuthenticated]);
  const offlineKeys = useMemo(() => new Set(offlineSets.map(s => s.key)), [offlineSets]);
  const setOffline = async (key, label, kind, files, on) => {
    const r = await window.ipcRenderer.invoke('telecloud-sync:offline-set', { key, label, kind, paths: files.map(f => f.path), on });
    if (!r?.success) { showToast(r?.error || t('Could not change it'), 'error'); return; }
    setOfflineSets(r.sets);
    showToast(on ? t('“{label}” is kept offline: its cloud tracks download in the background.', { label }) : t('“{label}” is no longer kept offline.', { label }));
  };

  const handleDownloadSong = async (file) => {
    const ipcRenderer = window.ipcRenderer;
    const storageType = file.storage_type || 'local';
    const name = file.metadata?.title || file.name;

    if (!await hasDownloadFolder()) return;
    const toastId = Date.now() + Math.random();
    setDownloadToasts(prev => [...prev, { id: toastId, name, progress: storageType === 'cloud' ? 0 : 30 }]);
    // Cloud-only: fetch it from TeleCloud first (progress from the download), then copy it out
    const onProgress = (e, p) => { if (p.path === file.path) setDownloadToasts(prev => prev.map(t => (t.id === toastId ? { ...t, progress: Math.min(95, p.progress) } : t))); };
    let result;
    try {
      if (storageType === 'cloud' || file.path.startsWith('tc://')) {
        ipcOn(ipcRenderer, 'telecloud-sync:download-progress', onProgress);
        const cached = await ipcRenderer.invoke('telecloud-sync:cache-track', file.path);
        if (!cached?.success) throw new Error(cached?.error || t('TeleCloud download failed'));
      }
      result = await ipcRenderer.invoke('download-song', file);
    } catch (err) {
      result = { success: false, error: err.message };
    } finally {
      ipcOff(ipcRenderer, 'telecloud-sync:download-progress', onProgress);
    }
    if (result?.success) {
      setDownloadToasts(prev => prev.map(t => (t.id === toastId ? { ...t, progress: 100 } : t)));
      // Saved into a music folder: the cloud track is now a local one too
      if (result.file) setMusicFiles(prev => prev.map(f => (f.path === (result.replaced || file.path) ? result.file : f)));
    } else {
      setDownloadToasts(prev => prev.filter(t => t.id !== toastId));
      showToast(t('Download failed: {value}', { value: result?.error || t('unknown error') }), 'error');
    }
    setTimeout(() => {
      setDownloadToasts(prev => prev.map(t => (t.id === toastId ? { ...t, leaving: true } : t)));
      setTimeout(() => setDownloadToasts(prev => prev.filter(t => t.id !== toastId)), 300);
    }, 2500);
  };

  // Recent, favourites, playlists and the queue keep copies of tracks from when they were added;
  // show them with the library's current data (cloud status, cache, tags)
  const libraryByPath = useMemo(() => new Map(musicFiles.map(f => [f.path, f])), [musicFiles]);
  const live = useCallback((list) => (list || []).map(f => (f && libraryByPath.get(f.path)) || f), [libraryByPath]);
  const recentLive = useMemo(() => live(recentPlayed), [live, recentPlayed]);
  const favoritesLive = useMemo(() => live(favorites), [live, favorites]);
  // smart playlists are worked out from the library, the history and the favourites each time
  const smartCtx = useMemo(() => ({ playCounts, lastPlayed, favorites: new Set(favorites.map(f => f.path)) }), [playCounts, lastPlayed, favorites]);
  const playlistsLive = useMemo(() => playlists.map(p => ({ ...p, songs: p.smart ? smartTracks(p.smart, musicFiles, smartCtx) : live(p.songs) })), [live, playlists, musicFiles, smartCtx]);
  // a kept album or playlist that gains a track keeps that one offline too (sent again; unchanged sets are ignored)
  useEffect(() => {
    if (!offlineSets.length || !libraryReady) return undefined;
    const timer = setTimeout(async () => {
      const idx = albumIndex(musicFiles);
      for (const s of offlineSets) {
        const files = s.key.startsWith('album:') ? idx.byKey.get(s.key.slice(6))?.songs
          : s.key.startsWith('playlist:') ? playlistsLive.find(p => String(p.id) === s.key.slice(9))?.songs : null;
        if (!files?.length) continue; // not loaded yet, or gone: Settings can stop keeping it
        const r = await window.ipcRenderer.invoke('telecloud-sync:offline-set', { key: s.key, label: s.label, kind: s.kind, paths: files.map(f => f.path), on: true }).catch(() => null);
        if (r?.changed) setOfflineSets(r.sets);
      }
    }, 3000);
    return () => clearTimeout(timer);
  }, [musicFiles, playlistsLive, offlineSets.length, libraryReady]);
  const currentLive = (currentFile && libraryByPath.get(currentFile.path)) || currentFile;

  const duplicates = useMemo(() => findDuplicates(musicFiles), [musicFiles]);
  useCoverAccent(currentLive, theme, !rightHidden);

  // ReplayGain "Auto": an album played in order keeps its own dynamics, anything else is levelled per track
  const playingPath = currentLive?.path;
  const autoGain = useMemo(() => {
    if (audioSettings.replayGain !== 'auto' || !playingPath) return null;
    if (isShuffle) return 'track';
    const idx = albumIndex(musicFiles);
    const album = idx.byPath.get(playingPath);
    if (!album || album.name === 'Unknown Album') return 'track';
    const at = playQueue.findIndex(f => f.path === playingPath);
    if (at < 0) return 'track';
    const near = [playQueue[at - 1], playQueue[at + 1]].filter(Boolean);
    return near.some(f => idx.byPath.get(f.path) === album) ? 'album' : 'track';
  }, [audioSettings.replayGain, playingPath, isShuffle, playQueue, musicFiles]);
  useEffect(() => {
    if (autoGain) window.ipcRenderer.invoke('player:replaygain-auto', autoGain).catch(() => {});
  }, [autoGain]);

  // ---- TeleCloud Remote: what remotes see goes out when it changes (and the position now and then);
  // their commands come back here and run like clicks on this computer
  const [remoteOn, setRemoteOn] = useState(false);
  const [remoteNotice, setRemoteNotice] = useState(null);
  // remotes ask for covers and pictures again when one changes here, and for lists when the library does
  const [remoteArt, setRemoteArt] = useState(0);
  useEffect(() => {
    const on = () => setRemoteArt(Date.now());
    window.addEventListener('telecloud:covers', on);
    window.addEventListener('telecloud:artists', on);
    return () => { window.removeEventListener('telecloud:covers', on); window.removeEventListener('telecloud:artists', on); };
  }, []);
  const remoteLibRev = useRef(0);
  const remoteLib = useMemo(() => { remoteLibRev.current += 1; return remoteLibRev.current; }, [musicFiles, favorites, playlists]); // eslint-disable-line react-hooks/exhaustive-deps
  const remoteSnapRef = useRef(null);
  const remoteSent = useRef({ key: '', pos: 0, at: 0 });
  const remoteCmdRef = useRef(null);
  const remoteQueryRef = useRef(null);
  useEffect(() => {
    const ipc = window.ipcRenderer;
    const apply = (s) => { remoteSent.current.key = ''; setRemoteOn(!!s?.running); };
    ipc.invoke('remote:status').then(apply).catch(() => {});
    const onStatus = (e, s) => { if (!!s?.running !== remoteOnRef.current) apply(s); };
    const onCommand = (e, c) => remoteCmdRef.current?.(c?.cmd, c?.args || {});
    ipcOn(ipc, 'remote:status', onStatus);
    // a remote browsing the library: answered from what this window already holds
    const onQuery = (e, q) => {
      let result;
      try { result = remoteQueryRef.current?.(q?.req || {}) ?? { error: 'not ready' }; } catch (err) { result = { error: err.message }; }
      ipc.invoke('remote:answer', { qid: q?.qid, result }).catch(() => {});
    };
    ipcOn(ipc, 'remote:status', onStatus);
    ipcOn(ipc, 'remote:command', onCommand);
    ipcOn(ipc, 'remote:query', onQuery);
    return () => { ipcOff(ipc, 'remote:status', onStatus); ipcOff(ipc, 'remote:command', onCommand); ipcOff(ipc, 'remote:query', onQuery); };
  }, []);
  const remoteOnRef = useRef(false);

  // Settings > Remote can keep the computer awake while music plays
  useEffect(() => { window.ipcRenderer.invoke('power:playing', !!isPlaying).catch(() => {}); }, [isPlaying]);
  remoteOnRef.current = remoteOn;
  // the Remote is told what changed after each render, and the position when it drifts from what it worked out
  const sendRemote = () => {
    const s = remoteSnapRef.current;
    if (!s) return;
    const currentTime = playClock.get();
    const key = JSON.stringify(s);
    const r = remoteSent.current;
    const expected = r.pos + (s.playing ? (performance.now() - r.at) / 1000 : 0);
    if (key === r.key && Math.abs(currentTime - expected) < 2 && performance.now() - r.at < 5000) return;
    r.key = key;
    r.pos = currentTime;
    r.at = performance.now();
    window.ipcRenderer.invoke('remote:state', { ...s, position: currentTime }).catch(() => {});
  };
  useEffect(sendRemote);
  useEffect(() => playClock.subscribe(() => sendRemote()), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Windows media controls (flyout, lock screen), media keys and the taskbar buttons
  useEffect(() => {
    const f = currentLive;
    window.ipcRenderer.invoke('media:state', f ? {
      path: f.path, title: f.metadata?.title || f.name, artist: f.metadata?.artist || '', album: f.metadata?.album || '',
      playing: isPlaying, duration: f.metadata?.duration || 0, position: playClock.get(),
      hasNext: followingIndex(currentIndex) >= 0, hasPrev: true, art: remoteArt,
    } : null).catch(() => {});
  }, [currentLive?.path, currentLive?.metadata?.title, currentLive?.metadata?.artist, isPlaying, playTime5, playQueue.length, currentIndex, loopMode, remoteArt]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const on = (e, c) => mediaCmdRef.current?.(c);
    ipcOn(window.ipcRenderer, 'media:command', on);
    return () => ipcOff(window.ipcRenderer, 'media:command', on);
  }, []);
  const mediaCmdRef = useRef(null);

  // The floating lyrics window: it is told the lyrics when the track changes, and where the music is
  const [floatLyrics, setFloatLyrics] = useState({ open: false, locked: false });
  useEffect(() => {
    const ipc = window.ipcRenderer;
    ipc.invoke('lyrics-float:status').then(s => s && setFloatLyrics(s)).catch(() => {});
    const on = (e, s) => s && setFloatLyrics(s);
    ipcOn(ipc, 'lyrics-float:changed', on);
    return () => ipcOff(ipc, 'lyrics-float:changed', on);
  }, []);
  const floatText = currentLive ? (currentLive.metadata?.lyrics || (lyricsFound?.path === currentLive.path ? lyricsFound.lyrics : '') || '') : '';
  useEffect(() => {
    if (!floatLyrics.open) return;
    window.ipcRenderer.invoke('lyrics-float:state', { lyrics: floatText, title: currentLive?.metadata?.title || currentLive?.name || '', artist: currentLive?.metadata?.artist || '', time: playClock.get(), playing: isPlaying }).catch(() => {});
  }, [floatLyrics.open, currentLive?.path, floatText]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!floatLyrics.open) return undefined;
    const send = (time) => window.ipcRenderer.invoke('lyrics-float:state', { time, playing: isPlaying }).catch(() => {});
    send(playClock.get());
    return playClock.subscribe(send);
  }, [floatLyrics.open, isPlaying]);

  // Music opened from Windows (Open with, or a double-click when TeleCloud is the default player): it plays
  // straight away and Now Playing opens. Several files at once become the queue.
  const openFilesRef = useRef(null);
  const openNpFor = useRef(null);
  const libraryByPathRef = useRef(libraryByPath);
  libraryByPathRef.current = libraryByPath;
  useEffect(() => {
    if (!libraryReady) return undefined;
    let timer = null;
    const take = async () => {
      const files = await window.ipcRenderer.invoke('open:take').catch(() => []);
      if (!files?.length) return;
      const list = files.map(f => libraryByPathRef.current.get(f.path) || f);
      openNpFor.current = list[0].path;
      openFilesRef.current?.(list);
    };
    take();
    // a multi-select "Open" sends the files one by one: gather them first
    const on = () => { clearTimeout(timer); timer = setTimeout(take, 300); };
    ipcOn(window.ipcRenderer, 'open:files', on);
    return () => { clearTimeout(timer); ipcOff(window.ipcRenderer, 'open:files', on); };
  }, [libraryReady]);
  openFilesRef.current = (list) => { setNowPlaying(null); playMusic(list[0], 0, list); };
  useEffect(() => {
    if (openNpFor.current && currentFile?.path === openNpFor.current) {
      openNpFor.current = null;
      setNowPlaying({ panel: undefined, origin: 'player' });
    }
  }, [currentFile?.path]);

  if (isCheckingAuth) {
    return <div className="app" />;
  }

  const sourceFiles = sourceFilter === 'all' ? musicFiles : musicFiles.filter(f => matchesSource(f, sourceFilter));
  const filteredMusicFiles = sourceFiles.filter(file => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return (file.metadata?.title?.toLowerCase().includes(q) || file.metadata?.artist?.toLowerCase().includes(q));
  });
  const cloudFiles = musicFiles.filter(f => storageOf(f).includes('cloud'));
  const queueFiles = live(playQueue.slice(currentIndex + 1));
  const visibleDevices = devices.filter(d => !disabledDevices.includes(d.deviceId || d.id));
  const signal = computeSignalPath({ stream: stream && currentLive && stream.path === currentLive.path ? stream : null, file: currentLive, selectedDevice, devices: visibleDevices, eqEnabled, volume, audioSettings: { ...audioSettings, autoGain }, audioOut: isPlaying ? audioOut : null, dsd: dsdInfo && currentLive && dsdInfo.path === currentLive.path ? dsdInfo : null, output: outputInfo,
    sound: (snd.active || snd.ab) ? { ab: snd.ab, summary: soundSummary(snd.sound, { guard: snd.curve.guard, ab: snd.ab, exclusive: selectedDevice !== '-1' }) } : null, clipping: clipping && isPlaying, released: dacReleased && !isPlaying, crossfadeSkip });
  signalRef.current = signal;
  const remoteTrack = (f) => remoteTrackOut(f);
  // the lyrics shown here: from the tags, or just found online for this track
  const remoteLyrics = currentLive ? (currentLive.metadata?.lyrics || (lyricsFound?.path === currentLive.path ? lyricsFound.lyrics : '') || '') : '';
  remoteSnapRef.current = remoteOn ? {
    lyrics: remoteLyrics.length, // remotes ask for the lines again when this changes
    notice: remoteNotice,
    art: remoteArt,
    lib: remoteLib,
    steps: (signal?.steps || []).slice(0, 14).map(x => ({ label: x.label, value: x.value, state: x.state, clip: !!x.clip })),
    track: currentLive ? { ...remoteTrackOut(currentLive), fav: favorites.some(f => f.path === currentLive.path) } : null, playing: isPlaying, volume, muted: isMuted, shuffle: isShuffle, repeat: loopMode,
    queue: queueFiles.slice(0, 200).map(remoteTrack), exclusive: selectedDevice !== '-1',
    outputs: [{ id: '-1', name: t('System default') }, ...visibleDevices.map(d => ({ id: d.deviceId || d.id, name: (d.name || '').replace(/ \(WASAPI\)$/, '') }))],
    output: selectedDevice, eq: !!eqEnabled, verdict: signal?.verdict, bitPerfect: !!signal?.bitPerfect, theme, sleep: sleepLabel,
  } : null;
  const isScanning = scanProgress?.status === 'inProgress';
  const wideView = currentView === 'settings' || currentView === 'eq-settings';

  const navigate = (view) => {
    setCurrentView(view);
    setSettingsTab(null);
    eqReturn.current = null;
    setSearchQuery('');
    setNowPlaying(null);
    if (view !== 'playlists') setSelectedPlaylistId(null);
    if (view === 'albums') setSelectedAlbum(null);
    if (view === 'artists') setSelectedArtist(null);
  };
  // Clicking an album or artist name anywhere opens its page (and leaves full screen)
  /** Open an album given a track of it, an album, or (when nothing better is known) its name */
  const openAlbum = (target, fromArtist) => {
    if (!target) return;
    const idx = albumIndex(musicFiles);
    const album = typeof target === 'string' ? idx.list.find(a => a.name === target) : target.path ? idx.byPath.get(target.path) : target;
    navigate('albums');
    setSelectedAlbum(album ? { ...album, fromArtist } : { name: String(target), fromArtist });
  };
  const openArtist = (name, tab = 'songs') => { if (!name) return; navigate('artists'); setSelectedArtist(name); setArtistTab(tab); };
  // The EQ button opens the EQ, and pressed again goes back to where it was opened; the EQ's own back button
  // does the same. From Settings > Sound it goes back to that tab, not to General.
  const closeEq = () => {
    const r = eqReturn.current;
    eqReturn.current = null;
    if (!r) { setCurrentView('settings'); return; }
    if (r.tab) setSettingsTab(r.tab);
    setCurrentView(r.view);
    if (r.nowPlaying) setNowPlaying(r.nowPlaying);
  };
  const openEq = (from) => {
    if (currentView === 'eq-settings') { closeEq(); return; }
    eqReturn.current = { view: currentView, tab: from === 'sound' ? 'eq' : null, nowPlaying };
    setNowPlaying(null);
    setCurrentView('eq-settings');
  };
  const openNowPlaying = (panel, origin = 'player') => currentFile && setNowPlaying({ panel, origin });

  const handleClearQueue = () => {
    setPlayQueue(playQueue.slice(0, currentIndex + 1));
    showToast(t('Queue cleared.'));
  };

  // Queue actions take an index into the tracks after the current one
  const handlePlayQueued = (i) => playMusic(playQueue[currentIndex + 1 + i], currentIndex + 1 + i, playQueue, { keepQueue: true });
  const handleMoveQueued = (from, to) => {
    const upcoming = playQueue.slice(currentIndex + 1);
    const [moved] = upcoming.splice(from, 1);
    upcoming.splice(to, 0, moved);
    setPlayQueue([...playQueue.slice(0, currentIndex + 1), ...upcoming]);
  };

  const handleRemoveFromQueue = (indexOffset) => {
    const targetIndex = currentIndex + 1 + indexOffset;
    const newQueue = [...playQueue];
    newQueue.splice(targetIndex, 1);
    setPlayQueue(newQueue);
  };

  // a command from a remote: the same handlers as the buttons here. Queue commands name the track too,
  // so one sent just as the queue changed can't hit the wrong track.
  // the Windows media controls, media keys, taskbar and tray: the same handlers as the buttons here
  mediaCmdRef.current = (c) => {
    switch (c?.cmd) {
      case 'toggle': handleTogglePlay(); break;
      case 'play': if (!isPlaying) handleTogglePlay(); break;
      case 'pause': if (isPlaying) handleTogglePlay(); break;
      case 'stop': if (isPlaying) handleTogglePlay(); break;
      case 'next': handleNext(); break;
      case 'prev': keyActionsRef.current.previous?.(); break;
      case 'seek': if (currentFile && Number.isFinite(c.time)) handleSeek(c.time); break;
      case 'sleep': setSleep(c.value || null); break;
      default: break;
    }
  };
  remoteCmdRef.current = (cmd, a) => {
    const upcoming = playQueue.slice(currentIndex + 1);
    const at = (i, p) => (upcoming[i]?.path === p ? i : upcoming.findIndex(f => f.path === p));
    switch (cmd) {
      case 'toggle': handleTogglePlay(); break;
      case 'next': handleNext(); break;
      case 'prev': keyActionsRef.current.previous?.(); break;
      case 'seek': if (currentFile) handleSeek(a.time); break;
      case 'sleep': setSleep(a.value || null); break;
      case 'volume': handleVolumeChange(a.volume); break;
      case 'mute': setMuted(!!a.on); break;
      case 'shuffle': handleToggleShuffle(); break;
      case 'repeat': if (a.mode) setLoopMode(a.mode); else handleToggleLoop(); break;
      case 'jump': { const i = at(a.index, a.path); if (i >= 0) handlePlayQueued(i); break; }
      case 'remove': { const i = at(a.index, a.path); if (i >= 0) handleRemoveFromQueue(i); break; }
      case 'move': if (upcoming[a.from]?.path === a.path) handleMoveQueued(a.from, Math.min(a.to, upcoming.length - 1)); break;
      case 'eq': setEqEnabled(!!a.on); break;
      case 'output': if (a.id === '-1' || visibleDevices.some(d => (d.deviceId || d.id) === a.id)) handleDeviceChange(a.id); break;
      // from the library on a remote: the list is worked out here again, from what the remote named
      case 'play': {
        const list = live(remoteSource(remoteCtx(), a.source));
        if (!list.length) break;
        if (a.shuffle) { const s = [...list].sort(() => Math.random() - 0.5); playMusic(s[0], 0, s); break; }
        const i = a.path ? list.findIndex(f => f.path === a.path) : 0;
        if (i >= 0) playMusic(list[i], i, list);
        break;
      }
      case 'queue': {
        const list = live(remoteSource(remoteCtx(), a.source));
        const files = a.path ? list.filter(f => f.path === a.path).slice(0, 1) : list;
        if (!files.length) break;
        if (a.next) handlePlayNextMany(files); else handleQueueMany(files);
        break;
      }
      case 'fav': {
        const f = libraryByPath.get(a.path) || currentLive?.path === a.path && currentLive;
        if (f && favorites.some(x => x.path === a.path) !== !!a.on) handleToggleFavorite(f);
        break;
      }
      default: break;
    }
  };
  const remoteCtx = () => ({ files: musicFiles, favorites: favoritesLive, recent: recentLive, playlists: playlistsLive, dedupe: skipDuplicates ? (l) => dedupeTracks(l) : null });
  remoteQueryRef.current = (req) => {
    if (req.kind !== 'lyrics') return remoteAnswer(remoteCtx(), req);
    // only the track that plays: what remotes show beside the music
    const p = parseLyrics(remoteLyrics);
    return { track: currentLive ? remoteTrackOut(currentLive) : null, synced: p.isSynced, lines: p.lines.slice(0, 2000).map(l => ({ time: p.isSynced ? l.time : null, text: l.text, ...(l.words ? { words: l.words.map(w => ({ time: w.time, text: w.text })), end: l.end ?? null } : {}) })) };
  };

  // .m3u / .m3u8: a file becomes a playlist of the tracks found in the library; the rest are listed
  const handleImportPlaylist = async () => {
    const r = await window.ipcRenderer.invoke('playlists:import');
    if (!r || r.canceled) return;
    if (!r.success) { showToast(t('Could not read that playlist: {error}', { error: r.error }), 'error'); return; }
    const songs = r.paths.map(p => libraryByPath.get(p)).filter(Boolean);
    const taken = new Set(playlists.map(p => p.name));
    let name = r.name || t('Imported playlist');
    for (let n = 2; taken.has(name); n++) name = `${r.name} (${n})`;
    const p = { id: Date.now().toString(), name, songs };
    const next = [...playlists, p];
    setPlaylists(next);
    window.ipcRenderer.invoke('save-store', 'playlists', forSaving(next));
    setSelectedPlaylistId(p.id);
    if (r.missing.length) {
      const shown = r.missing.slice(0, 12).map(m => `• ${m}`).join('\n');
      await alertDialog({
        title: t('{length} of {total} tracks found', { length: songs.length, total: r.total }),
        message: t('“{name}” has the tracks that are in your library. {value} not, so {length|it was|they were} left out:\n\n{shown}{value2}', { name, value: r.missing.length === 1 ? t('This one is') : t('These {length} are', { length: r.missing.length }), length: r.missing.length, shown, value2: r.missing.length > 12 ? t('\n…and {value} more', { value: r.missing.length - 12 }) : '' }),
        tone: 'info', icon: 'playlist',
      });
    } else {
      showToast(t('Imported “{name}”: {length|# track|# tracks}', { name, length: songs.length }), 'success');
    }
  };
  const handleExportPlaylist = async (playlist) => {
    const r = await window.ipcRenderer.invoke('playlists:export', { name: playlist.name, paths: playlist.songs.map(f => f.path) });
    if (!r || r.canceled) return;
    if (!r.success) { showToast(t('Could not save the playlist: {error}', { error: r.error }), 'error'); return; }
    showToast(t('Saved {written|# track|# tracks}{value}', { written: r.written, value: r.cloudOnly ? t('; {cloudOnly} only in TeleCloud {cloudOnly|has|have} no file and {cloudOnly|was|were} left out', { cloudOnly: r.cloudOnly }) : '' }), r.cloudOnly ? 'info' : 'success');
  };

  const handleSaveQueueAsPlaylist = () => {
    if (queueFiles.length === 0) {
      showToast(t('Queue is empty.'));
      return;
    }
    const newPlaylist = { id: Date.now().toString(), name: `Queue Playlist`, songs: queueFiles };
    const newPlaylists = [...playlists, newPlaylist];
    setPlaylists(newPlaylists);
    window.ipcRenderer.invoke('save-store', 'playlists', newPlaylists);
    showToast(t('Saved as Queue Playlist'));
  };

  const storageNames = new Map(storages.map(s => [String(s.peerId), s.title]));
  const openBackupTo = storages.length ? (files, label) => { refreshStorages(); setStorageDialog({ files, label }); } : null;
  const songListProps = {
    currentFile: currentLive, isPlaying, onPlay: playMusic, onToggleFavorite: handleToggleFavorite, onAddPlaylist: handleAddPlaylist,
    onDeleteSong: handleDeleteSong, onDownloadSong: handleDownloadSong, onDownloadAlbum: handleDownloadAlbum, favorites: favoritesLive, onCheckSpectrum: setSpectrumFile,
    onBackupTo: openBackupTo ? (file) => openBackupTo([file], `“${file.metadata?.title || file.name}”`) : undefined,
    onBackupMany: openBackupTo || undefined,
    onRemoveFromCloud: storages.length ? handleRemoveFromCloud : undefined,
    storageNames,
  };
  const handleOpenLocation = async (file) => {
    const r = await window.ipcRenderer.invoke('show-in-folder', file.path);
    if (!r?.success) showToast(r?.error || t('Could not open that folder'), 'error');
  };
  const songActions = {
    onOpenLocation: handleOpenLocation,
    onAddPlaylist: handleAddPlaylist, onBackupTo: songListProps.onBackupTo, onBackupMany: songListProps.onBackupMany,
    onRemoveFromCloud: songListProps.onRemoveFromCloud, storageNames,
    onQueueMany: handleQueueMany, onPlayNextMany: handlePlayNextMany, onRepeat: handleRepeat, onFavoriteMany: handleFavoriteMany, onDeleteMany: handleDeleteMany,
    openAlbum, openArtist, playCounts,
    duplicates, skipDuplicates, setSkipDuplicates, openDuplicates: () => navigate('duplicates'),
    qualityFlags, qualityBackground, setQualityBackground, onQualityCheck: setSpectrumFile, qualityCopySign, setQualityCopySign,
    offlineKeys, offlineSets, setOffline, onDownloadMany: (files) => handleDownloadAlbum(files, t('{n|# track|# tracks}', { n: files.length })),
    autoContinue, setAutoContinue,
    snd, eq, clipping, openEq: () => openEq('sound'), soundExclusive: selectedDevice !== '-1',
    artistFilter, setArtistFilter,
    dedupe: skipDuplicates ? (list) => dedupeTracks(list) : null,
    countUnique: (list) => (skipDuplicates ? list.filter(f => !duplicates.has(f.path)).length : list.length),
    onEditLyrics: (file) => setLyricsFile(file), lyricsFound,
    onEditInfo: (files) => setMetaFiles(files),
    allFiles: musicFiles, coverFound,
    onEditCover: (files) => setCoverFiles(coverTargets(files, musicFiles)),
    onSaveCoverFound: async () => {
      if (!coverFound) return;
      const r = await window.ipcRenderer.invoke('covers:save', { paths: coverFound.paths, image: coverFound.image });
      showToast(r?.success ? t('Cover saved') : t('Could not save the cover: {error}', { error: r?.error }), r?.success ? 'success' : 'error');
    },
    onSaveFound: async () => {
      if (!lyricsFound) return;
      const r = await window.ipcRenderer.invoke('lyrics:save', { path: lyricsFound.path, lyrics: lyricsFound.lyrics });
      showToast(r?.success ? t('Lyrics saved') : t('Could not save lyrics: {error}', { error: r?.error }), r?.success ? 'success' : 'error');
    },
  };
  // the playing track with lyrics found online filled in (until they are saved)
  const lyricsLive = currentLive && !currentLive.metadata?.lyrics && lyricsFound?.path === currentLive.path
    ? { ...currentLive, metadata: { ...currentLive.metadata, lyrics: lyricsFound.lyrics } } : currentLive;

  const renderView = () => {
    if (searchQuery) {
      return (
        <div className="view">
          <SearchView
            searchQuery={searchQuery}
            musicFiles={sourceFiles}
            playlists={playlistsLive}
            recentPlayed={recentLive}
            onPlay={playMusic}
            onNavClick={setCurrentView}
            setSelectedAlbum={setSelectedAlbum}
            setSearchQuery={setSearchQuery}
            onOpenPlaylist={(id) => { navigate('playlists'); setSelectedPlaylistId(id); }}
            songListProps={songListProps}
          />
        </div>
      );
    }
    switch (currentView) {
      case 'settings':
        return (
          <div className="view">
            <SettingsView
              currentView={currentView}
              theme={theme}
              setTheme={setTheme}
              setDisabledDevices={setDisabledDevices}
              musicFolderList={musicFolderList}
              setMusicFolderList={setMusicFolderList}
              onRefreshFolder={handleRefreshFolder}
              setMusicFiles={setMusicFiles}
              onOpenEq={() => openEq('sound')}
              initialTab={settingsTab}
              onShortcutsChange={setKeyboardShortcuts}
              onAudioSettingsChange={setAudioSettings}
            />
          </div>
        );
      case 'eq-settings':
        return (
          <div className="view">
            <EqSettingsView
              onBack={closeEq}
              eq={eq}
              deviceName={selectedDevice === '-1' ? t('System default') : (devices.find(d => (d.deviceId || d.id) === selectedDevice)?.name || 'this output')}
            />
          </div>
        );
      case 'home':
        return (
          <div className="view">
            <Homepage
              musicFiles={sourceFiles}
              recentPlayed={recentLive}
              onPlay={playMusic}
              onNavClick={navigate}
              setSelectedAlbum={setSelectedAlbum}
              syncStatus={syncStatus}
              syncProgress={syncProgress}
              songListProps={songListProps}
            />
          </div>
        );
      case 'duplicates':
        return (
          <div className="view">
            <SongList
              {...songListProps}
              title={t('Duplicates')}
              subtitle={t('{size} extra {size2|copy|copies}: the better copy of each track stays in your library', { size: duplicates.size.toLocaleString(), size2: duplicates.size })}
              musicFiles={musicFiles.filter(f => duplicates.has(f.path))}
            />
          </div>
        );
      case 'dashboard':
        return <div className="view"><DashboardView musicFiles={musicFiles} onPlay={playMusic} /></div>;
      case 'favorites':
        return <div className="view"><FavoritesView {...songListProps} /></div>;
      case 'recent':
        return <div className="view"><RecentView {...songListProps} recentPlayed={recentLive} /></div>;
      case 'folders':
        return <div className="view"><FoldersView {...songListProps} musicFiles={sourceFiles} roots={musicFolderList} /></div>;
      case 'playlists':
        return (
          <div className="view">
            <PlaylistsView
              playlists={playlistsLive} setPlaylists={(next) => setPlaylists(forSaving(next))}
              onSavePlaylists={data => window.ipcRenderer.invoke('save-store', 'playlists', forSaving(data))}
              smartCtx={smartCtx} allFiles={musicFiles} onImport={handleImportPlaylist} onExport={handleExportPlaylist}
              currentFile={currentLive} isPlaying={isPlaying} onPlay={playMusic} onToggleFavorite={handleToggleFavorite} favorites={favoritesLive}
              onDeleteSong={handleDeleteSong} onDownloadSong={handleDownloadSong}
              onBackupMany={songListProps.onBackupMany} onBackupTo={songListProps.onBackupTo} storageNames={storageNames} onRemoveFromCloud={songListProps.onRemoveFromCloud}
              selectedPlaylistId={selectedPlaylistId} onSelectPlaylist={setSelectedPlaylistId}
              createSignal={createPlaylistSignal}
            />
          </div>
        );
      case 'artists':
        return <div className="view"><ArtistsView musicFiles={sourceFiles} {...songListProps} selectedArtist={selectedArtist} setSelectedArtist={setSelectedArtist} artistTab={artistTab} setArtistTab={setArtistTab} /></div>;
      case 'albums':
        return (
          <div className="view">
            <AlbumsView
              musicFiles={sourceFiles}
              {...songListProps}
              selectedAlbum={selectedAlbum}
              setSelectedAlbum={setSelectedAlbum}
              onDeleteAlbum={handleDeleteAlbum}
            />
          </div>
        );
      case 'telecloud':
        return (
          <div className="view">
            <SongList
              {...songListProps}
              musicFiles={tcStorageFilter === 'all' ? cloudFiles : cloudFiles.filter(f => String(f.telegram_channel_id) === String(tcStorageFilter))}
              title="TeleCloud"
              subtitle={syncStatus?.isAuthenticated
                ? t('{length} tracks backed up to Telegram', { length: cloudFiles.length.toLocaleString() })
                : syncStatus?.sessionEnded
                  ? t('Telegram signed TeleCloud out. Your backups are kept: sign in again in Settings > TeleCloud Sync')
                  : t('Not connected — set up TeleCloud Sync in Settings')}
              toolbar={storages.length > 1 && (
                <div className="storage-filter" role="tablist" aria-label={t('Storage')}>
                  <button className={tcStorageFilter === 'all' ? 'on' : ''} onClick={() => setTcStorageFilter('all')}>{t('All')}<span className="n">{cloudFiles.length.toLocaleString()}</span></button>
                  {storages.map(s => (
                    <button key={s.id} className={String(tcStorageFilter) === String(s.peerId) ? 'on' : ''} onClick={() => setTcStorageFilter(String(s.peerId))}>
                      <Icon name={s.kind === 'self' ? 'heart' : 'cloud'} />{s.title}<span className="n">{cloudFiles.filter(f => String(f.telegram_channel_id) === String(s.peerId)).length.toLocaleString()}</span>
                    </button>
                  ))}
                </div>
              )}
              onInfoClick={() => setIsInfoModalOpen(true)}
              showSort
              prefKey="telecloud"
            />
          </div>
        );
      default:
        return (
          <div className="view">
            <SongList
              {...songListProps}
              musicFiles={filteredMusicFiles}
              title={t('Library')}
              onInfoClick={() => setIsInfoModalOpen(true)}
              showSort
              prefKey="library"
            />
          </div>
        );
    }
  };

  return (
    <SongActions.Provider value={songActions}>
    <Relabel>
    {showFps && <FpsMeter />}
    <TitleBar subtitle={currentLive ? `${currentLive.metadata?.title || currentLive.name}${currentLive.metadata?.artist ? ` · ${currentLive.metadata.artist}` : ''}` : null} />
    <div className={`app ${isSidebarCollapsed ? 'side-collapsed' : ''} ${wideView ? 'no-right' : rightHidden ? 'right-hidden' : ''} ${nowPlaying && currentFile && !nowPlaying.closing ? 'np-mode' : ''}`}>
      <OverflowTooltip />
      <Sidebar
        currentView={currentView}
        onNavClick={navigate}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={() => setIsSidebarCollapsed(c => !c)}
        counts={{ library: musicFiles.length, favorites: favorites.length, cloud: cloudFiles.length }}
        playlists={playlistsLive}
        selectedPlaylistId={selectedPlaylistId}
        onOpenPlaylist={(id) => { navigate('playlists'); setSelectedPlaylistId(id); }}
        onCreatePlaylist={() => { navigate('playlists'); setCreatePlaylistSignal(n => n + 1); }}
        signal={signal}
        stream={stream && currentLive && stream.path === currentLive.path ? stream : null}
        devices={visibleDevices}
        onDevicesOpen={() => window.ipcRenderer.invoke('get-audio-devices').then(l => applyDevicesRef.current?.(l))}
        selectedDevice={selectedDevice}
        onDeviceChange={handleDeviceChange}
      />

      <main className="main">
        <Header
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          source={sourceFilter}
          onSourceChange={setSourceFilter}
          onRefresh={() => handleRefreshFolder()}
          isScanning={isScanning}
          theme={themeKind(theme)}
          onToggleTheme={() => setTheme((t) => {
            const other = themeKind(t) === 'dark' ? 'light' : 'dark';
            const last = readPref(`tc-theme-${other}`);
            return isTheme(last) && themeKind(last) === other ? last : other;
          })}
          onOpenSettings={() => navigate('settings')}
          panel={wideView ? null : !rightHidden}
          onTogglePanel={() => setRightHidden(h => !h)}
        />
        {renderView()}
      </main>

      <RightPanel
        currentFile={lyricsLive}
        playing={isPlaying}
        floatOpen={floatLyrics.open}
        onFloatLyrics={() => window.ipcRenderer.invoke('lyrics-float:toggle')}
        onSeek={handleSeek}
        signal={signal}
        stream={stream && currentLive && stream.path === currentLive.path ? stream : null}
        eqEnabled={eqEnabled}
        setEqEnabled={setEqEnabled}
        onOpenEq={openEq}
        lyricsCollapsed={lyricsCollapsed}
        onToggleLyrics={() => setLyricsCollapsed(c => !c)}
        onExpandLyrics={() => openNowPlaying('lyrics', 'panel')}
        onOpenNowPlaying={() => openNowPlaying(undefined, 'panel')}
        onHide={() => setRightHidden(true)}
        queueFiles={queueFiles}
        onPlayQueued={handlePlayQueued}
        onMoveQueued={handleMoveQueued}
      />

      {nowPlaying && currentFile && (
        <NowPlayingFullscreen
          currentFile={lyricsLive}
            playing={isPlaying}
          onSeek={handleSeek}
          signal={signal}
        stream={stream && currentLive && stream.path === currentLive.path ? stream : null}
          queueFiles={queueFiles}
          onPlayQueued={handlePlayQueued}
          onMoveQueued={handleMoveQueued}
          onRemoveQueued={handleRemoveFromQueue}
          initialPanel={nowPlaying.panel}
          origin={nowPlaying.origin}
          closeRequested={!!nowPlaying.closing}
          onClosingStart={() => setNowPlaying(n => (n ? { ...n, closing: true } : n))}
          onClose={() => setNowPlaying(null)}
        />
      )}

      <PlayerBar
        waveOn={look.waveSeek}
        waveFile={currentLive ? (((currentLive.storage_type || 'local') !== 'cloud' && !currentLive.path.startsWith('tc://')) ? currentLive.path : (currentLive.cache_path || null)) : null}
        sleepLabel={sleepLabel}
        onSetSleep={setSleep}
        currentFile={currentLive}
        isPlaying={isPlaying}
        onSeek={handleSeek}
        onTogglePlay={handleTogglePlay}
        onNext={handleNext}
        onPrev={handlePrev}
        volume={volume}
        onVolumeChange={handleVolumeChange}
        muted={isMuted}
        onToggleMute={handleToggleMute}
        selectedDevice={selectedDevice}
        loopMode={loopMode}
        onToggleLoop={handleToggleLoop}
        isShuffle={isShuffle}
        onToggleShuffle={handleToggleShuffle}
        isQueueOpen={isQueueOpen}
        onToggleQueue={() => setIsQueueOpen(o => !o)}
        queueFiles={queueFiles}
        onPlayQueued={handlePlayQueued}
        onMoveQueued={handleMoveQueued}
        onClearQueue={handleClearQueue}
        onRemoveFromQueue={handleRemoveFromQueue}
        onSaveQueueAsPlaylist={handleSaveQueueAsPlaylist}
        onToggleFavorite={handleToggleFavorite}
        isFavorite={currentFile ? favorites.some(f => f.path === currentFile.path) : false}
        eqEnabled={eqEnabled}
        setEqEnabled={setEqEnabled}
        onOpenEq={openEq}
        signal={signal}
        stream={stream && currentLive && stream.path === currentLive.path ? stream : null}
        onOpenNowPlaying={() => (nowPlaying ? setNowPlaying(n => ({ ...n, closing: true })) : openNowPlaying(undefined, 'player'))}
      />

      {storageDialog && (
        <StorageDialog
          files={live(storageDialog.files)} label={storageDialog.label} storages={storages}
          onClose={() => setStorageDialog(null)}
          onDone={(msg) => { showToast(msg, 'info'); refreshStorages(); }}
        />
      )}

      <Modal isOpen={isInfoModalOpen} onClose={() => setIsInfoModalOpen(false)} title={t('What the badges mean')}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '4px 2px' }}>
          {[...SOURCE_HELP, ...QUALITY_HELP].map((b, i) => (
            <div key={i} style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
              <span style={{ minWidth: 130, display: 'flex', gap: 4, flexWrap: 'wrap' }}>{b.tags.map(([cls, label]) => <span key={label} className={`badge ${cls} mono`}>{label}</span>)}</span>
              <span style={{ fontSize: 13, color: 'var(--text-2)' }}>{b.text}</span>
            </div>
          ))}
        </div>
      </Modal>

      <Presence show={!!toastMessage} ms={260}>
        <div className={`toast ${toastType === 'error' ? 'error' : toastType === 'info' ? 'info' : ''}`} role="status">
          <Icon name={toastType === 'error' ? 'alert' : toastType === 'info' ? 'info' : 'check'} />
          {toastMessage}
        </div>
      </Presence>

      {playlistModalData && (
        <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setPlaylistModalData(null); }}>
          <div className="card modal-card">
            <h3>{playlistModalData.length > 1 ? t('Add {length} tracks to playlist', { length: playlistModalData.length }) : t('Add to playlist')}</h3>
            <div className="list">
              {playlists.some(p => !p.smart) ? playlists.filter(p => !p.smart).map(p => (
                <button key={p.id} className="menu-item" onClick={() => confirmAddPlaylist(p.id, playlistModalData)}>
                  <Icon name="playlist" />{p.name}
                  <span style={{ marginLeft: 'auto', color: 'var(--text-3)', fontSize: 12 }}>{p.songs?.length || 0}</span>
                </button>
              )) : <div className="empty">{t('No playlists yet.')}</div>}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn-ghost" style={{ flex: 1 }} onClick={() => { setPlaylistModalData(null); navigate('playlists'); setCreatePlaylistSignal(n => n + 1); }}>{t('New playlist')}</button>
              <button className="btn-ghost" style={{ flex: 1 }} onClick={() => setPlaylistModalData(null)}>{t('Cancel')}</button>
            </div>
          </div>
        </div>
      )}

      <DialogHost />

      {metaFiles && (
        <MetadataDialog
          files={metaFiles}
          onClose={() => setMetaFiles(null)}
          onDone={(r) => {
            if (!r?.success) { showToast(t('Could not save tags: {value}', { value: r?.error || t('unknown error') }), 'error'); return; }
            if (r.coverOnly) { showToast(t('Cover saved')); return; }
            const byPath = new Map((r.files || []).filter(Boolean).map(f => [f.path, f]));
            setMusicFiles(prev => prev.map(f => byPath.get(f.path) || f));
            setCurrentFile(f => (f && byPath.has(f.path) ? byPath.get(f.path) : f));
            if (r.errors?.length) showToast(t('{length|# file|# files} could not be changed: {error}', { length: r.errors.length, error: r.errors[0].error }), 'error');
            else showToast(byPath.size === 1 ? t('Track info saved') : t('Saved {size} tracks', { size: byPath.size }));
          }}
        />
      )}

      {whatsNew && <WhatsNewDialog releases={whatsNew} onClose={() => setWhatsNew(null)} />}

      {coverFiles && (
        <CoverDialog
          files={coverFiles}
          onClose={() => setCoverFiles(null)}
          onSaved={(r) => showToast(r.errors?.length ? t('Cover saved, but {length|# file|# files} could not be changed', { length: r.errors.length }) : t('Cover saved'), r.errors?.length ? 'error' : 'success')}
        />
      )}

      {lyricsFile && (
        <LyricsDialog
          file={lyricsFile}
          onClose={() => setLyricsFile(null)}
          playingPath={currentFile?.path}
          isPlaying={isPlaying}
          onPlayFile={(f) => playMusic(f, 0, [f])}
          onTogglePlay={handleTogglePlay}
          onSeek={handleSeek}
          onSaved={(r) => showToast(r.error ? t('Could not save lyrics: {error}', { error: r.error }) : r.cloudOnly ? t('Lyrics saved to your library') : t('Lyrics saved{value}', { value: r.saved?.length ? ` (${r.saved.join(' + ').replace('lrc', '.lrc file')})` : '' }), r.error ? 'error' : 'success')}
        />
      )}

      {spectrumFile && (
        <SpectrumModal file={spectrumFile} onClose={() => setSpectrumFile(null)} theme={theme} signCopy={qualityCopySign} />
      )}

      <div className="float-stack">
        <QualityNotice />
        {offlineProgress && (
          <div className="card float-card">
            <div className="row">
              {offlineProgress.state === 'done' ? <Icon name="check" style={{ color: 'var(--ok)' }} /> : <span className="ring" />}
              <div style={{ minWidth: 0 }}>
                <b>{offlineProgress.state === 'done' ? t('Kept offline') : t('Keeping offline…')}</b>
                <small>{offlineProgress.state === 'done'
                  ? (offlineProgress.failed ? t('{n} downloaded, {failed} could not be', { n: offlineProgress.done, failed: offlineProgress.failed }) : t('{n|# track|# tracks} downloaded', { n: offlineProgress.done }))
                  : `${offlineProgress.done + 1} / ${offlineProgress.total} · ${offlineProgress.name || ''}`}</small>
              </div>
            </div>
            {offlineProgress.state !== 'done' && <div style={{ marginTop: 10 }}><Progress value={(offlineProgress.done / Math.max(1, offlineProgress.total)) * 100} /></div>}
          </div>
        )}
        <Presence show={update.state === 'ready' && !updateDismissed}>
          <div className="card float-card">
            <div className="row">
              <Icon name="download" style={{ color: 'var(--accent)' }} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <b>TeleCloud {t('{next} is ready', { next: update.next })}</b>
                <small>{t('Installs when you restart, or the next time you quit.')}</small>
              </div>
            </div>
            <div className="row" style={{ marginTop: 10, justifyContent: 'flex-end' }}>
              <button className="btn-ghost" style={{ padding: '5px 12px' }} onClick={() => setUpdateDismissed(true)}>{t('Later')}</button>
              <button className="btn-primary" style={{ padding: '6px 14px', fontSize: 13 }} onClick={() => window.ipcRenderer.invoke('update:install')}>{t('Restart now')}</button>
            </div>
          </div>
        </Presence>
        <Presence show={!!scanProgress}>
          {scanProgress ? (
          <div className="card float-card">
            <div className="row">
              {scanProgress.status === 'inProgress' ? <span className="ring" /> : <Icon name="check" style={{ color: 'var(--ok)' }} />}
              <div style={{ minWidth: 0 }}>
                <b>{scanProgress.status === 'inProgress'
                  ? (scanProgress.type === 'scanning' ? t('Scanning…') : t('Refreshing…'))
                  : (scanProgress.type === 'scanning' ? t('Scan complete') : t('Refresh complete'))}</b>
                <small>{scanProgress.message}</small>
              </div>
              {scanProgress.status === 'inProgress' && (
                <button className="btn-ghost" style={{ marginLeft: 'auto', padding: '5px 12px' }} onClick={() => window.ipcRenderer.invoke('library:cancel')} title={t('Stop scanning; tracks read so far are kept')}>
                  {t('Stop')}
                </button>
              )}
            </div>
            {scanProgress.status === 'inProgress' && scanProgress.total > 0 && (
              <div style={{ marginTop: 10 }}><Progress value={(scanProgress.current / scanProgress.total) * 100} /></div>
            )}
          </div>
          ) : null}
        </Presence>
        {downloadToasts.map(toast => (
          <div key={toast.id} className={`card float-card ${toast.leaving ? 'leaving' : ''}`}>
            <div className="row" style={{ marginBottom: 8 }}>
              {toast.progress === 100 ? <Icon name="check" style={{ color: 'var(--ok)' }} /> : <Icon name="download" />}
              <div style={{ minWidth: 0, flex: 1 }}>
                <b>{toast.progress === 100 ? t('Download complete') : t('Downloading…')}</b>
                <small>{toast.name}</small>
              </div>
              <span className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>{toast.progress}%</span>
            </div>
            <div className="progress"><span style={{ width: `${toast.progress}%` }} /></div>
          </div>
        ))}
      </div>
    </div>
    </Relabel>
    </SongActions.Provider>
  );
}

export default App;