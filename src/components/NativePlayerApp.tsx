import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Captions,
  Cast,
  ChevronDown,
  ChevronUp,
  HardDriveDownload,
  Info,
  ListVideo,
  Maximize2,
  Monitor,
  Power,
  SkipForward,
  Smartphone,
  Sparkles,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { fetchCatalog, fetchYoutubeOEmbed } from '../core/apiClient';
import { Tv90RemoteBridge, type PonteSessionInfo } from '../core/remoteBridge';
import {
  cleanSongTitle,
  computeRandomStartTime,
  pickNextVideo,
  pickPoolVideo,
} from '../core/scheduleEngine';
import type {
  CastDeviceInfo,
  CastEventPayload,
  KidsOfflineManifest,
  RemoteCommand,
  Tv90Catalog,
  TvMode,
} from '../core/types';
import { CastModal } from './CastModal';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { CreditsModal } from './CreditsModal';
import { GuideDrawer } from './GuideDrawer';
import { KidsSyncView } from './KidsSyncView';
import { LocalVideoStage } from './LocalVideoStage';
import { YouTubeStage, type AspectMode } from './YouTubeStage';

interface NativePlayerAppProps {
  onOpenExternal: (url: string) => void;
}

export function NativePlayerApp({ onOpenExternal }: NativePlayerAppProps) {
  const [catalog, setCatalog] = useState<Tv90Catalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [powered, setPowered] = useState(true);
  const [mode, setMode] = useState<TvMode>('PADRAO');
  const [channelIdx, setChannelIdx] = useState(0);
  const [videoId, setVideoId] = useState<string | null>(null);
  const [startSec, setStartSec] = useState(0);
  const [videoTitle, setVideoTitle] = useState('');

  const [volume, setVolume] = useState(80);
  const [muted, setMuted] = useState(false);
  const [crtEnabled, setCrtEnabled] = useState(true);
  const [captionsEnabled, setCaptionsEnabled] = useState(false);
  const [aspectMode, setAspectMode] = useState<AspectMode>('orig');

  const [guideOpen, setGuideOpen] = useState(false);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [castOpen, setCastOpen] = useState(false);
  const [kidsSyncOpen, setKidsSyncOpen] = useState(false);
  const [offlineManifest, setOfflineManifest] = useState<KidsOfflineManifest | null>(null);
  const [contextPos, setContextPos] = useState<{ x: number; y: number } | null>(null);
  const [osdVisible, setOsdVisible] = useState(true);
  const [digitBuffer, setDigitBuffer] = useState('');

  const [ponteSession, setPonteSession] = useState<PonteSessionInfo | null>(null);
  const [remoteClients, setRemoteClients] = useState(0);
  const [activeCast, setActiveCast] = useState<{
    device: CastDeviceInfo;
    castType: 'exact' | 'tv90_app';
    status: CastEventPayload['status'];
    playerState?: string;
  } | null>(null);

  const seenByChannelRef = useRef<Map<number, string[]>>(new Map());
  const poolRecentRef = useRef<string[]>([]);
  const brokenRef = useRef<Set<string>>(new Set());
  const currentTimeRef = useRef<number>(0);
  const lastCastSyncKeyRef = useRef<string>('');
  const lastFinishedCastKeyRef = useRef<string>('');
  const activeCastRef = useRef<typeof activeCast>(null);
  activeCastRef.current = activeCast;
  const osdTimerRef = useRef<number | null>(null);
  const digitTimerRef = useRef<number | null>(null);
  const bridgeRef = useRef<Tv90RemoteBridge | null>(null);

  const showOsd = useCallback((ms = 4000) => {
    setOsdVisible(true);
    if (osdTimerRef.current) clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => setOsdVisible(false), ms);
  }, []);

  const playFromChannel = useCallback(
    (cat: Tv90Catalog, targetIdx: number, targetMode: TvMode, excludeId?: string) => {
      if (targetMode === 'KIDS' || targetMode === 'MUSICA') {
        const picked = pickPoolVideo(
          cat.channels,
          targetMode,
          poolRecentRef.current,
          brokenRef.current,
          excludeId,
        );
        if (!picked) {
          setVideoId(null);
          setVideoTitle('');
          return;
        }
        const chIndex = cat.channels.indexOf(picked.channel);
        poolRecentRef.current = [...poolRecentRef.current.slice(-30), picked.video.id];
        setChannelIdx(chIndex >= 0 ? chIndex : targetIdx);
        setVideoId(picked.video.id);
        const s = computeRandomStartTime(picked.video.id, targetMode, cat.shortDurations);
        currentTimeRef.current = s;
        setStartSec(s);
        showOsd();
        return;
      }

      const ch = cat.channels[targetIdx];
      if (!ch) return;
      const seen = seenByChannelRef.current.get(ch.number) ?? [];
      const next = pickNextVideo(ch, targetMode, seen, brokenRef.current, excludeId);
      if (!next) {
        setChannelIdx(targetIdx);
        setVideoId(null);
        setVideoTitle('');
        showOsd();
        return;
      }
      seenByChannelRef.current.set(ch.number, [...seen.slice(-299), next.id]);
      setChannelIdx(targetIdx);
      setVideoId(next.id);
      const s = computeRandomStartTime(next.id, targetMode, cat.shortDurations);
      currentTimeRef.current = s;
      setStartSec(s);
      showOsd();
    },
    [showOsd],
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchCatalog()
      .then((cat) => {
        if (!active) return;
        setCatalog(cat);
        playFromChannel(cat, 0, 'PADRAO');
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(err instanceof Error ? err.message : 'Erro ao carregar catálogo');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [playFromChannel]);

  const refreshOfflineManifest = useCallback(() => {
    const desktop = window.tv90Desktop;
    if (!desktop?.isElectron || !desktop.kidsOfflineGetManifest) return;
    desktop
      .kidsOfflineGetManifest()
      .then((manifest) => {
        if (!manifest) return;
        setOfflineManifest(manifest);
        for (const failedId of Object.keys(manifest.failures || {})) {
          brokenRef.current.add(failedId);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshOfflineManifest();
  }, [refreshOfflineManifest]);

  const offlineAvailableSet = useMemo(
    () => new Set(offlineManifest?.availableIds ?? []),
    [offlineManifest],
  );
  const localVideoSrc =
    videoId && offlineManifest?.mediaBaseUrl && offlineAvailableSet.has(videoId)
      ? `${offlineManifest.mediaBaseUrl}/offline-media/${videoId}.mp4`
      : null;

  useEffect(() => {
    if (!videoId) {
      setVideoTitle('');
      return;
    }
    const localMeta = offlineManifest?.index?.[videoId];
    if (localMeta?.title) {
      setVideoTitle(mode === 'MUSICA' ? cleanSongTitle(localMeta.title) : localMeta.title);
      return;
    }
    let cancelled = false;
    setVideoTitle('Sintonizando...');
    fetchYoutubeOEmbed(videoId).then((info) => {
      if (cancelled) return;
      const raw = info?.title || '';
      setVideoTitle(raw ? (mode === 'MUSICA' ? cleanSongTitle(raw) : raw) : '');
    });
    return () => {
      cancelled = true;
    };
  }, [videoId, mode, offlineManifest]);

  const mainChannelsCount = useMemo(
    () => (catalog ? catalog.channels.filter((c) => !c.hidden).length : 0),
    [catalog],
  );

  const stepChannel = useCallback(
    (delta: number) => {
      if (!catalog || mainChannelsCount === 0) return;
      if (mode === 'KIDS' || mode === 'MUSICA') {
        playFromChannel(catalog, channelIdx, mode, videoId ?? undefined);
        return;
      }
      const base = channelIdx >= mainChannelsCount ? 0 : channelIdx;
      const nextIdx = (base + delta + mainChannelsCount) % mainChannelsCount;
      playFromChannel(catalog, nextIdx, mode);
    },
    [catalog, mainChannelsCount, mode, channelIdx, videoId, playFromChannel],
  );

  const tuneChannelNumber = useCallback(
    (num: number) => {
      if (!catalog) return;
      const idx = catalog.channels.findIndex((c) => c.number === num);
      if (idx !== -1) {
        playFromChannel(catalog, idx, mode);
      } else {
        showOsd(2500);
      }
    },
    [catalog, mode, playFromChannel, showOsd],
  );

  const handleDigit = useCallback(
    (d: string) => {
      const nextBuf = (digitBuffer + d).slice(-4);
      setDigitBuffer(nextBuf);
      if (digitTimerRef.current) clearTimeout(digitTimerRef.current);

      if (nextBuf === '1406') {
        setDigitBuffer('');
        tuneChannelNumber(1406);
        return;
      }

      if (nextBuf.length >= 2 && !'1406'.startsWith(nextBuf)) {
        const parsed = Number(nextBuf);
        setDigitBuffer('');
        tuneChannelNumber(parsed);
        return;
      }

      digitTimerRef.current = window.setTimeout(() => {
        const parsed = Number(nextBuf);
        setDigitBuffer('');
        if (!Number.isNaN(parsed)) tuneChannelNumber(parsed);
      }, 1500);
    },
    [digitBuffer, tuneChannelNumber],
  );

  const handleRemoteCommand = useCallback(
    (cmd: RemoteCommand, arg?: string) => {
      switch (cmd) {
        case 'power':
          setPowered((p) => !p);
          break;
        case 'chup':
        case 'next':
          stepChannel(1);
          break;
        case 'chdown':
        case 'prev':
          stepChannel(-1);
          break;
        case 'volup':
          setMuted(false);
          setVolume((v) => Math.min(100, v + 5));
          showOsd(2000);
          break;
        case 'voldown':
          setVolume((v) => Math.max(0, v - 5));
          showOsd(2000);
          break;
        case 'mute':
          setMuted((m) => !m);
          showOsd(2000);
          break;
        case 'menu':
          setGuideOpen((g) => !g);
          break;
        case 'info':
          showOsd(5000);
          break;
        case 'digit':
          if (arg) handleDigit(arg);
          break;
        case 'shortcut':
          if (arg === 'mode-padrao' && catalog) {
            setMode('PADRAO');
            playFromChannel(catalog, 0, 'PADRAO');
          } else if (arg === 'mode-aovivo' && catalog) {
            setMode('AOVIVO');
            playFromChannel(catalog, 0, 'AOVIVO');
          } else if (arg === 'mode-kids' && catalog) {
            setMode('KIDS');
            playFromChannel(catalog, 0, 'KIDS');
          } else if (arg === 'mode-musica' && catalog) {
            setMode('MUSICA');
            playFromChannel(catalog, 0, 'MUSICA');
          }
          break;
        default:
          break;
      }
    },
    [stepChannel, showOsd, handleDigit, catalog, playFromChannel],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        stepChannel(1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        stepChannel(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setMuted(false);
        setVolume((v) => Math.min(100, v + 5));
        showOsd(2000);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setVolume((v) => Math.max(0, v - 5));
        showOsd(2000);
      } else if (/^[0-9]$/.test(e.key)) {
        handleDigit(e.key);
      } else if (e.key.toLowerCase() === 'm') {
        setGuideOpen((g) => !g);
      } else if (e.key.toLowerCase() === 'i') {
        showOsd(5000);
      } else if (e.key === ' ' || e.key.toLowerCase() === 'n') {
        e.preventDefault();
        if (catalog) playFromChannel(catalog, channelIdx, mode, videoId ?? undefined);
      } else if (e.key.toLowerCase() === 'f') {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else document.documentElement.requestFullscreen().catch(() => {});
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepChannel, handleDigit, showOsd, catalog, channelIdx, mode, videoId, playFromChannel]);

  const toggleRemotePairing = async () => {
    if (ponteSession) {
      bridgeRef.current?.stop();
      bridgeRef.current = null;
      setPonteSession(null);
      setRemoteClients(0);
      return;
    }
    const currentChannel = catalog?.channels[channelIdx];
    const bridge = new Tv90RemoteBridge(
      () => ({
        powered,
        ch: currentChannel?.number ?? 2,
        name: currentChannel?.name ?? 'CULTURA',
        menu: guideOpen,
        modal: creditsOpen,
        game: false,
        kids: mode === 'KIDS',
        musica: mode === 'MUSICA',
        cast: false,
      }),
      {
        onPaired: (s) => setPonteSession(s),
        onClientCount: (n) => setRemoteClients(n),
        onCommand: handleRemoteCommand,
      },
    );
    bridgeRef.current = bridge;
    await bridge.start();
  };

  useEffect(() => {
    bridgeRef.current?.pushState();
  }, [powered, channelIdx, mode, guideOpen, creditsOpen]);

  useEffect(() => () => bridgeRef.current?.stop(), []);

  useEffect(() => {
    const desktop = window.tv90Desktop;
    if (!desktop?.isElectron) return;
    return desktop.onCastEvent((ev) => {
      if (ev.status === 'idle') {
        setActiveCast(null);
        lastCastSyncKeyRef.current = '';
        return;
      }
      if (ev.device && (ev.status === 'connected' || ev.status === 'connecting')) {
        setActiveCast({
          device: ev.device,
          castType: ev.castType ?? 'exact',
          status: ev.status,
          playerState: ev.playerState,
        });
      }
      if (
        ev.status === 'connected' &&
        ev.castType === 'exact' &&
        ev.state?.idleReason === 'FINISHED' &&
        catalog
      ) {
        const endedVid = String(ev.state.videoId || videoId || '');
        const finishKey = `${endedVid}:${channelIdx}:${mode}`;
        if (endedVid && lastFinishedCastKeyRef.current !== finishKey) {
          lastFinishedCastKeyRef.current = finishKey;
          playFromChannel(catalog, channelIdx, mode, endedVid);
        }
      }
    });
  }, [catalog, channelIdx, mode, videoId, playFromChannel]);

  useEffect(() => {
    const desktop = window.tv90Desktop;
    const cast = activeCastRef.current;
    if (!desktop?.isElectron || !cast || cast.status !== 'connected' || !catalog) return;

    const currentCh = catalog.channels[channelIdx];
    const syncKey =
      cast.castType === 'exact'
        ? `${videoId ?? ''}:${currentCh?.number ?? ''}:${mode}`
        : `app:${currentCh?.number ?? ''}:${mode}`;

    if (!syncKey || lastCastSyncKeyRef.current === syncKey) return;
    if (cast.castType === 'exact' && !videoId) return;

    const timer = window.setTimeout(() => {
      const latestCast = activeCastRef.current;
      if (!latestCast || latestCast.status !== 'connected') return;
      lastCastSyncKeyRef.current = syncKey;
      desktop
        .castConnect(latestCast.device, {
          castType: latestCast.castType,
          videoId: videoId || undefined,
          title: videoTitle && videoTitle !== 'Sintonizando...' ? videoTitle : undefined,
          currentTime: currentTimeRef.current,
          channelNumber: currentCh?.number,
          channelName: currentCh?.name,
          mode,
        })
        .catch(() => {
          if (latestCast.castType === 'exact' && videoId && catalog) {
            brokenRef.current.add(videoId);
            playFromChannel(catalog, channelIdx, mode, videoId);
          }
        });
    }, 450);

    return () => window.clearTimeout(timer);
  }, [videoId, videoTitle, channelIdx, mode, catalog, activeCast?.status]);

  const currentChannel = catalog?.channels[channelIdx];
  const knownRatio = videoId ? catalog?.aspectRatios.get(videoId) : undefined;

  const contextItems: ContextMenuItem[] = [
    {
      id: 'cast',
      label: 'Transmitir para a TV...',
      icon: <Cast size={15} />,
      accent: true,
      onSelect: () => setCastOpen(true),
    },
    {
      id: 'next-prog',
      label: 'Próximo programa',
      icon: <SkipForward size={15} />,
      dividerBefore: true,
      onSelect: () => catalog && playFromChannel(catalog, channelIdx, mode, videoId ?? undefined),
    },
    {
      id: 'ch-up',
      label: 'Próximo canal (CH+)',
      icon: <ChevronUp size={15} />,
      onSelect: () => stepChannel(1),
    },
    {
      id: 'ch-down',
      label: 'Canal anterior (CH-)',
      icon: <ChevronDown size={15} />,
      onSelect: () => stepChannel(-1),
    },
    {
      id: 'mute',
      label: muted ? 'Ativar som' : 'Silenciar (Mudo)',
      icon: muted ? <Volume2 size={15} /> : <VolumeX size={15} />,
      dividerBefore: true,
      onSelect: () => setMuted((m) => !m),
    },
    {
      id: 'crt',
      label: crtEnabled ? 'Desativar filtro CRT' : 'Ativar filtro CRT',
      icon: <Sparkles size={15} />,
      onSelect: () => setCrtEnabled((c) => !c),
    },
    {
      id: 'cc',
      label: captionsEnabled ? 'Desativar legendas (CC)' : 'Ativar legendas (CC)',
      icon: <Captions size={15} />,
      onSelect: () => setCaptionsEnabled((c) => !c),
    },
    {
      id: 'fs',
      label: 'Tela cheia',
      icon: <Maximize2 size={15} />,
      dividerBefore: true,
      onSelect: () => {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else document.documentElement.requestFullscreen().catch(() => {});
      },
    },
  ];

  if (loading) {
    return (
      <div className="state-screen">
        <p className="vcr-font">SINTONIZANDO TV 90...</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="state-screen">
        <p className="error-text">{loadError}</p>
        <button type="button" className="btn-primary" onClick={() => window.location.reload()}>
          Tentar novamente
        </button>
      </div>
    );
  }

  return (
    <div className="native-shell">
      <div
        className="stage-wrapper"
        onContextMenu={(e) => {
          e.preventDefault();
          setContextPos({ x: e.clientX, y: e.clientY });
        }}
      >
        {localVideoSrc && videoId ? (
          <LocalVideoStage
            src={localVideoSrc}
            videoId={videoId}
            startSeconds={startSec}
            volume={volume}
            muted={muted}
            crtEnabled={crtEnabled}
            aspectMode={aspectMode}
            knownRatio={knownRatio}
            powered={powered}
            onVideoEnded={() => {
              if (activeCastRef.current?.status === 'connected' && activeCastRef.current.castType === 'exact') {
                return;
              }
              if (catalog) playFromChannel(catalog, channelIdx, mode, videoId ?? undefined);
            }}
            onVideoError={() => {
              if (videoId && catalog) {
                brokenRef.current.add(videoId);
                playFromChannel(catalog, channelIdx, mode, videoId);
              }
            }}
            onTimeUpdate={(sec) => {
              currentTimeRef.current = sec;
            }}
          />
        ) : (
          <YouTubeStage
            videoId={videoId}
            startSeconds={startSec}
            volume={volume}
            muted={muted}
            crtEnabled={crtEnabled}
            captionsEnabled={captionsEnabled}
            aspectMode={aspectMode}
            knownRatio={knownRatio}
            powered={powered}
            onVideoEnded={() => {
              if (activeCastRef.current?.status === 'connected' && activeCastRef.current.castType === 'exact') {
                return;
              }
              if (catalog) playFromChannel(catalog, channelIdx, mode, videoId ?? undefined);
            }}
            onVideoError={() => {
              if (videoId && catalog) {
                brokenRef.current.add(videoId);
                playFromChannel(catalog, channelIdx, mode, videoId);
              }
            }}
            onTimeUpdate={(sec) => {
              currentTimeRef.current = sec;
            }}
          />
        )}

        {powered && (osdVisible || digitBuffer) && (
          <div className="tv-osd">
            <div className="osd-top-right vcr-font">
              {digitBuffer
                ? `CH ${digitBuffer}-`
                : `CH ${String(currentChannel?.number ?? 0).padStart(2, '0')} ${currentChannel?.name ?? ''}`}
            </div>
            <div className="osd-top-left vcr-font">
              MODO: {mode} • VOL {muted ? 'MUDO' : `${volume}%`}
              {localVideoSrc ? ' • OFFLINE' : ''}
            </div>
            {videoTitle && (
              <div className="osd-bottom-left vcr-font">
                {mode === 'MUSICA' ? '♪ ' : '▶ '}
                {videoTitle}
              </div>
            )}
          </div>
        )}

        {ponteSession && (
          <div className="ponte-banner">
            <Smartphone size={16} />
            <span>
              Controle celular: acesse <strong>tv90.com.br/qr</strong> e digite{' '}
              <strong className="vcr-font">{ponteSession.code}</strong> ({remoteClients} conectado
              {remoteClients === 1 ? '' : 's'})
            </span>
          </div>
        )}

        <GuideDrawer
          open={guideOpen}
          channels={catalog?.channels ?? []}
          currentChannelIdx={channelIdx}
          currentMode={mode}
          onSelectChannel={(idx) => {
            if (catalog) playFromChannel(catalog, idx, mode);
            setGuideOpen(false);
          }}
          onSelectMode={(nextMode) => {
            setMode(nextMode);
            if (catalog) playFromChannel(catalog, channelIdx, nextMode);
          }}
          onNextVideo={() => catalog && playFromChannel(catalog, channelIdx, mode, videoId ?? undefined)}
          onClose={() => setGuideOpen(false)}
        />
      </div>

      <footer className="control-dock">
        <div className="dock-group">
          <button
            type="button"
            className={`dock-btn ${powered ? 'active-green' : ''}`}
            onClick={() => setPowered((p) => !p)}
            title="Ligar / Desligar"
          >
            <Power size={16} />
          </button>
          <button type="button" className="dock-btn" onClick={() => stepChannel(-1)} title="Canal -">
            <ChevronDown size={16} />
          </button>
          <span className="dock-ch vcr-font">
            {String(currentChannel?.number ?? 0).padStart(2, '0')} {currentChannel?.name ?? ''}
          </span>
          <button type="button" className="dock-btn" onClick={() => stepChannel(1)} title="Canal +">
            <ChevronUp size={16} />
          </button>
        </div>

        <div className="dock-group">
          <button
            type="button"
            className="dock-btn"
            onClick={() => setMuted((m) => !m)}
            title="Mudo"
          >
            {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>
          <input
            type="range"
            min={0}
            max={100}
            value={muted ? 0 : volume}
            onChange={(e) => {
              setMuted(false);
              setVolume(Number(e.target.value));
            }}
            aria-label="Volume"
          />
        </div>

        <div className="dock-group">
          <button
            type="button"
            className={`dock-btn ${guideOpen ? 'active' : ''}`}
            onClick={() => setGuideOpen((g) => !g)}
          >
            <ListVideo size={15} /> Grade / Modos
          </button>
          <button
            type="button"
            className={`dock-btn ${crtEnabled ? 'active' : ''}`}
            onClick={() => setCrtEnabled((c) => !c)}
            title="Filtro CRT"
          >
            <Sparkles size={15} /> CRT
          </button>
          <button
            type="button"
            className={`dock-btn ${captionsEnabled ? 'active' : ''}`}
            onClick={() => setCaptionsEnabled((c) => !c)}
            title="Legendas (CC)"
          >
            <Captions size={15} /> CC
          </button>
          <button
            type="button"
            className="dock-btn"
            onClick={() =>
              setAspectMode((a) => (a === 'orig' ? 'zoom' : a === 'zoom' ? 'estica' : 'orig'))
            }
            title="Proporção da tela"
          >
            <Monitor size={15} /> {aspectMode.toUpperCase()}
          </button>
          <button
            type="button"
            className={`dock-btn ${ponteSession ? 'active' : ''}`}
            onClick={toggleRemotePairing}
            title="Parear controle no celular"
          >
            <Smartphone size={15} /> Controle
          </button>
          <button
            type="button"
            className={`dock-btn ${activeCast ? 'active-green' : ''}`}
            onClick={() => setCastOpen(true)}
            title="Transmitir para a TV (Chromecast / Smart TV)"
          >
            <Cast size={15} /> {activeCast ? `TV: ${activeCast.device.name}` : 'Transmitir'}
          </button>
          <button type="button" className="dock-btn" onClick={() => showOsd(5000)} title="Info OSD">
            <Info size={15} />
          </button>
          <button
            type="button"
            className="dock-btn"
            onClick={() => {
              if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
              else document.documentElement.requestFullscreen().catch(() => {});
            }}
            title="Tela cheia"
          >
            <Maximize2 size={15} />
          </button>
        </div>

        <div className="dock-group">
          {window.tv90Desktop?.isElectron && (
            <button
              type="button"
              className={`dock-btn ${kidsSyncOpen ? 'active' : ''}`}
              onClick={() => setKidsSyncOpen(true)}
              title="Baixar e gerenciar Modo Kids Offline (720p)"
            >
              <HardDriveDownload size={15} /> Kids Offline ({offlineAvailableSet.size})
            </button>
          )}
          <button type="button" className="dock-btn" onClick={() => setCreditsOpen(true)}>
            <Users size={15} /> Créditos ({catalog ? '360+ acervos' : '...'})
          </button>
        </div>
      </footer>

      <KidsSyncView
        open={kidsSyncOpen}
        onClose={() => {
          setKidsSyncOpen(false);
          refreshOfflineManifest();
        }}
        onSyncUpdated={refreshOfflineManifest}
      />
      <CreditsModal
        open={creditsOpen}
        onClose={() => setCreditsOpen(false)}
        onOpenExternal={onOpenExternal}
      />
      <CastModal
        open={castOpen}
        videoId={videoId}
        videoTitle={videoTitle}
        currentTime={currentTimeRef.current}
        currentChannelNumber={currentChannel?.number}
        currentChannelName={currentChannel?.name}
        currentMode={mode}
        onCastStarted={({ device, castType }) => {
          const chNum = currentChannel?.number ?? '';
          lastCastSyncKeyRef.current =
            castType === 'exact' ? `${videoId ?? ''}:${chNum}:${mode}` : `app:${chNum}:${mode}`;
          setActiveCast({ device, castType, status: 'connected' });
          setMuted(true);
        }}
        onClose={() => setCastOpen(false)}
        onOpenExternal={onOpenExternal}
      />
      <ContextMenu
        position={contextPos}
        items={contextItems}
        onClose={() => setContextPos(null)}
      />
    </div>
  );
}
