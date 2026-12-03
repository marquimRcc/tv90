import { useEffect, useRef, useState } from 'react';
import { Check, Circle, FolderOpen, Loader2, Pause, Play, RotateCcw, X } from 'lucide-react';
import type { KidsOfflineProgress } from '../core/types';

interface KidsSyncViewProps {
  open: boolean;
  standalone?: boolean;
  onClose?: () => void;
  onSyncUpdated?: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx >= 2 ? 2 : 0)} ${units[idx]}`;
}

export function KidsSyncView({ open, standalone = false, onClose, onSyncUpdated }: KidsSyncViewProps) {
  const [progress, setProgress] = useState<KidsOfflineProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [cookiesBrowser, setCookiesBrowser] = useState<string>('chrome');
  const logBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open || !window.tv90Desktop?.isElectron) return;
    let active = true;

    window.tv90Desktop
      .kidsOfflineGetStatus()
      .then((status) => {
        if (active && status) setProgress(status);
      })
      .catch(() => {});

    const unsub = window.tv90Desktop.onKidsOfflineProgress((payload) => {
      if (!active) return;
      setProgress(payload);
      if (payload.finished || payload.cancelled) {
        onSyncUpdated?.();
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [open, onSyncUpdated]);

  useEffect(() => {
    const el = logBoxRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [progress?.logs.length]);

  if (!open) return null;

  const isElectron = Boolean(window.tv90Desktop?.isElectron);
  const currentStage = progress?.stages.find((s) => s.id === progress.currentStageId);
  const stageTitle = progress?.finished
    ? '6. Sincronização Modo Kids Concluída'
    : progress?.running
      ? currentStage?.label || '3. Download 720p (H.264 / AAC)'
      : progress?.cancelled
        ? 'Sincronização Pausada'
        : 'Pronto para Sincronizar Modo Kids Offline';

  const cur = progress?.currentVideo;
  const pct = progress?.overallPercent ?? 0;

  const handleStart = async (retryFailures = false) => {
    if (!window.tv90Desktop?.isElectron) return;
    setBusy(true);
    try {
      await window.tv90Desktop.kidsOfflineStartSync({
        retryFailures,
        cookiesFromBrowser: cookiesBrowser,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    if (!window.tv90Desktop?.isElectron) return;
    await window.tv90Desktop.kidsOfflineStopSync();
  };

  const content = (
    <div className={`nx-window ${standalone ? 'nx-standalone' : ''}`}>
      <header className="nx-header">
        <div className="nx-brand">
          <img src="./icons/tv90-canal90.png" alt="TV 90" className="nx-icon" />
          <div>
            <h1 className="nx-title">TV 90 — Sincronizador Modo Kids (720p Offline)</h1>
            <p className="nx-subtitle">
              Acervo Kids em MP4 (H.264 + AAC) • Destino: {progress?.baseDir || '/run/media/marcos/ArquivosTB/Arquivos/Anos90/ModoKids'}
            </p>
          </div>
        </div>
        {!standalone && onClose && (
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar">
            <X size={18} />
          </button>
        )}
      </header>

      <section className="nx-progress-card">
        <div className="nx-progress-top">
          <div>
            <div className="nx-stage-heading">{stageTitle}</div>
            <div className="nx-stage-sub">
              {progress
                ? `${progress.completed} / ${progress.totalUnique} vídeos prontos (${pct.toFixed(1)}%)`
                : 'Carregando estado...'}
              {progress && progress.failed > 0 ? ` • ${progress.failed} indisponíveis` : ''}
              {progress ? ` • ${formatBytes(progress.totalBytesOnDisk)} em disco` : ''}
            </div>
          </div>
          <div className="nx-percent-big">{pct.toFixed(1)}%</div>
        </div>

        <div className="nx-bar-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <div className="nx-bar-fill" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
        </div>

        {cur && (
          <div className="nx-current-video">
            <span className="nx-cur-name">
              <strong>[{cur.channels.join('/')}]</strong> {cur.title || cur.videoId} ({cur.videoId})
            </span>
            <span className="nx-cur-stats">
              {cur.percent.toFixed(1)}% • <strong>{cur.speed}</strong> • ETA {cur.eta}
              {cur.totalBytes > 0 ? ` • ${formatBytes(cur.downloadedBytes)} / ${formatBytes(cur.totalBytes)}` : ''}
            </span>
          </div>
        )}
      </section>

      <section className="nx-section">
        <div className="nx-section-label">ETAPAS DA SINCRONIZAÇÃO OFFLINE:</div>
        <div className="nx-stages-grid">
          {(progress?.stages || []).map((stage) => (
            <div key={stage.id} className={`nx-stage-item status-${stage.status}`}>
              <span className="nx-stage-icon">
                {stage.status === 'done' ? (
                  <Check size={14} />
                ) : stage.status === 'active' ? (
                  <Loader2 size={14} className="spin" />
                ) : (
                  <Circle size={12} />
                )}
              </span>
              <span>{stage.label}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="nx-section nx-log-section">
        <div className="nx-section-label">LOG DE ATIVIDADE EM TEMPO REAL:</div>
        <div ref={logBoxRef} className="nx-log-box">
          {!isElectron && (
            <div className="nx-log-line">
              Disponível apenas no aplicativo Desktop (Electron) para gravar arquivos em disco local.
            </div>
          )}
          {isElectron && (progress?.logs.length ?? 0) === 0 && (
            <div className="nx-log-line muted">
              Clique em &ldquo;Iniciar Download 720p&rdquo; para baixar os vídeos pendentes do Modo Kids.
            </div>
          )}
          {(progress?.logs || []).map((line, i) => (
            <div key={`${i}-${line.slice(0, 18)}`} className="nx-log-line">
              {line}
            </div>
          ))}
        </div>
      </section>

      <footer className="nx-footer">
        <div className="nx-footer-meta">
          ext4 •{' '}
          <strong>{progress ? `${formatBytes(progress.diskFreeBytes)} livres` : '...'}</strong>
          {progress?.cpuTempC != null ? ` • CPU ${progress.cpuTempC}°C` : ''}
          {progress?.nvmeTempC != null ? ` • NVMe ${progress.nvmeTempC}°C` : ''}
          {progress?.hddTempC != null ? ` • HDD ${progress.hddTempC}°C` : ' • HDD (rode sudo modprobe drivetemp)'}
          {' • 720p H.264/AAC'}
        </div>
        <div className="nx-footer-actions">
          {isElectron && (
            <>
              <select
                className="dock-btn"
                value={cookiesBrowser}
                disabled={Boolean(progress?.running)}
                onChange={(e) => setCookiesBrowser(e.target.value)}
                title="Navegador usado para cookies do YouTube"
              >
                <option value="firefox">Cookies: Firefox</option>
                <option value="chrome">Cookies: Chrome</option>
                <option value="brave">Cookies: Brave</option>
                <option value="">Sem cookies</option>
              </select>
              <button
                type="button"
                className="dock-btn"
                onClick={() => window.tv90Desktop?.kidsOfflineOpenDir()}
              >
                <FolderOpen size={14} /> Abrir Pasta
              </button>

              {progress?.running ? (
                <button type="button" className="dock-btn nx-btn-warn" onClick={handleStop}>
                  <Pause size={14} /> Pausar
                </button>
              ) : (
                <>
                  {(progress?.failed ?? 0) > 0 && (
                    <button
                      type="button"
                      className="dock-btn"
                      disabled={busy}
                      onClick={() => handleStart(true)}
                      title="Tentar novamente os vídeos que falharam"
                    >
                      <RotateCcw size={14} /> Retentar falhas ({progress?.failed})
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-primary nx-btn-start"
                    disabled={busy}
                    onClick={() => handleStart(false)}
                  >
                    <Play size={14} />{' '}
                    {progress && progress.completed > 0 && progress.completed < progress.totalUnique
                      ? 'Retomar Download 720p'
                      : 'Iniciar Download 720p'}
                  </button>
                </>
              )}
            </>
          )}
          {!standalone && onClose && (
            <button type="button" className="dock-btn" onClick={onClose}>
              Fechar
            </button>
          )}
        </div>
      </footer>
    </div>
  );

  if (standalone) {
    return <div className="nx-standalone-shell">{content}</div>;
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Sincronização Modo Kids Offline">
      {content}
    </div>
  );
}
