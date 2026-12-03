import { useEffect, useMemo, useRef, useState } from 'react';
import type { AspectMode } from './YouTubeStage';

interface LocalVideoStageProps {
  src: string;
  videoId: string;
  startSeconds: number;
  volume: number;
  muted: boolean;
  crtEnabled: boolean;
  aspectMode: AspectMode;
  knownRatio?: number;
  powered: boolean;
  onVideoEnded?: () => void;
  onVideoError?: () => void;
  onTimeUpdate?: (seconds: number) => void;
}

export function LocalVideoStage({
  src,
  videoId,
  startSeconds,
  volume,
  muted,
  crtEnabled,
  aspectMode,
  knownRatio,
  powered,
  onVideoEnded,
  onVideoError,
  onTimeUpdate,
}: LocalVideoStageProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const staticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [tuningStatic, setTuningStatic] = useState(true);
  const seekAppliedRef = useRef(false);

  useEffect(() => {
    seekAppliedRef.current = false;
    if (powered && src) {
      setTuningStatic(true);
      const t = window.setTimeout(() => setTuningStatic(false), 1200);
      return () => window.clearTimeout(t);
    }
    setTuningStatic(false);
    return undefined;
  }, [src, videoId, powered]);

  useEffect(() => {
    if (!tuningStatic || !powered) return;
    const canvas = staticCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const drawNoise = () => {
      const img = ctx.createImageData(canvas.width, canvas.height);
      const data = img.data;
      for (let i = 0; i < data.length; i += 4) {
        const v = (Math.random() * 255) | 0;
        data[i] = v;
        data[i + 1] = v;
        data[i + 2] = v;
        data[i + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      rafId = requestAnimationFrame(drawNoise);
    };
    rafId = requestAnimationFrame(drawNoise);
    return () => cancelAnimationFrame(rafId);
  }, [tuningStatic, powered]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = muted;
    el.volume = Math.max(0, Math.min(1, volume / 100));
  }, [muted, volume]);

  const stageClass = useMemo(() => {
    const classes = ['tv-stage', `aspect-${aspectMode}`];
    if (crtEnabled) classes.push('crt-on');
    if (knownRatio && knownRatio < 1.45 && aspectMode === 'orig') {
      classes.push('ratio-4-3');
    }
    return classes.join(' ');
  }, [aspectMode, crtEnabled, knownRatio]);

  return (
    <div className={stageClass}>
      {powered && src ? (
        <video
          ref={videoRef}
          key={src}
          className="yt-frame local-video-frame"
          src={src}
          autoPlay
          playsInline
          muted={muted}
          onLoadedMetadata={() => {
            const el = videoRef.current;
            if (!el) return;
            el.volume = Math.max(0, Math.min(1, volume / 100));
            el.muted = muted;
            if (!seekAppliedRef.current && startSeconds > 0 && Number.isFinite(el.duration)) {
              const target = startSeconds < el.duration - 2 ? startSeconds : 0;
              el.currentTime = target;
              seekAppliedRef.current = true;
            }
          }}
          onPlaying={() => {
            window.setTimeout(() => setTuningStatic(false), 180);
          }}
          onTimeUpdate={() => {
            const el = videoRef.current;
            if (el) onTimeUpdate?.(el.currentTime);
          }}
          onEnded={() => onVideoEnded?.()}
          onError={() => onVideoError?.()}
        />
      ) : (
        <div className="tv-off-screen">
          <span className="vcr-font">TV DESLIGADA</span>
        </div>
      )}

      {powered && tuningStatic && (
        <canvas ref={staticCanvasRef} className="tv-static" width={160} height={120} />
      )}
      {crtEnabled && <div className="crt-scanlines" aria-hidden="true" />}
      {crtEnabled && <div className="crt-vignette" aria-hidden="true" />}
    </div>
  );
}
