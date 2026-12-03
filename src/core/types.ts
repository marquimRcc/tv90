export type PeriodCode = 'MANHA' | 'TARDE' | 'NOITE' | 'MADRUGADA';
export type DayCode = 'DOM' | 'SEG' | 'TER' | 'QUA' | 'QUI' | 'SEX' | 'SAB';
export type TvMode = 'PADRAO' | 'AOVIVO' | 'KIDS' | 'MUSICA';

export interface VideoEntry {
  id: string;
  dia: string;
  horarios: PeriodCode[];
  kids: boolean;
  musica: boolean;
  c90?: boolean;
}

export interface ChannelInfo {
  name: string;
  number: number;
  hidden?: boolean;
  egg?: boolean;
  videos: VideoEntry[];
}

export interface RawVideosLista {
  v: number;
  canais: Record<string, Array<[string, string, PeriodCode[], number, number?]>>;
}

export interface Tv90Catalog {
  version: number;
  channels: ChannelInfo[];
  aspectRatios: Map<string, number>;
  shortDurations: Record<string, number>;
  removedIds: Set<string>;
}

export interface CreditChannel {
  channelId: string;
  name: string;
  videoCount: number;
  url: string;
}

export interface CreditsPayload {
  updatedAt: number;
  channels: CreditChannel[];
}

export interface MuralPost {
  nome: string;
  avatar: number;
  cervejas: number;
  mensagem: string;
  ts: number;
}

export interface YoutubeOEmbedInfo {
  title: string;
  author_name?: string;
  author_url?: string;
  width?: number;
  height?: number;
  thumbnail_url?: string;
}

export type RemoteCommand =
  | 'power'
  | 'play'
  | 'pause'
  | 'back'
  | 'menu'
  | 'ok'
  | 'chup'
  | 'chdown'
  | 'next'
  | 'prev'
  | 'volup'
  | 'voldown'
  | 'mute'
  | 'digit'
  | 'info'
  | 'clock'
  | 'modes'
  | 'tvfs'
  | 'shortcut';

export interface CastDeviceInfo {
  id: string;
  name: string;
  model: string;
  host: string;
  port: number;
}

export interface CastSyncContext {
  castType?: 'exact' | 'tv90_app';
  videoId?: string;
  title?: string;
  channelNumber?: number;
  channelName?: string;
  mode?: TvMode;
  currentTime?: number;
}

export interface CastEventPayload {
  status: 'idle' | 'connecting' | 'connected' | 'error';
  castType?: 'exact' | 'tv90_app';
  playerState?: string;
  device?: CastDeviceInfo;
  state?: Record<string, unknown>;
  error?: string;
}

export interface KidsOfflineMeta {
  videoId: string;
  file: string;
  channels: string[];
  title: string;
  duration?: number;
  width?: number;
  height?: number;
  uploader?: string;
  sizeBytes: number;
  downloadedAt: number;
}

export interface KidsOfflineManifest {
  baseDir: string;
  mediaBaseUrl: string;
  availableIds: string[];
  index: Record<string, KidsOfflineMeta>;
  failures: Record<string, { videoId: string; reason: string; failedAt: number }>;
  totalBytesOnDisk: number;
  diskFreeBytes: number;
}

export interface KidsOfflineStageItem {
  id: number;
  label: string;
  status: 'pending' | 'active' | 'done' | 'error';
}

export interface KidsOfflineCurrentVideo {
  videoId: string;
  channels: string[];
  index: number;
  total: number;
  title: string;
  percent: number;
  speed: string;
  eta: string;
  downloadedBytes: number;
  totalBytes: number;
}

export interface KidsOfflineProgress {
  running: boolean;
  finished: boolean;
  cancelled: boolean;
  error: string;
  baseDir: string;
  currentStageId: number;
  stages: KidsOfflineStageItem[];
  totalUnique: number;
  completed: number;
  downloaded: number;
  skipped: number;
  failed: number;
  overallPercent: number;
  currentVideo: KidsOfflineCurrentVideo | null;
  totalBytesOnDisk: number;
  diskFreeBytes: number;
  diskTotalBytes?: number;
  cpuTempC?: number | null;
  hddTempC?: number | null;
  nvmeTempC?: number | null;
  startedAt: number;
  logs: string[];
}

export interface DesktopBridge {
  isElectron: true;
  platform: string;
  fetchText: (pathOrUrl: string) => Promise<{ ok: boolean; status: number; text: string }>;
  postJson: (pathOrUrl: string, body: unknown, contentType?: string) => Promise<{ ok: boolean; status: number; text: string }>;
  openExternal: (url: string) => Promise<void>;
  setFullscreen: (on: boolean) => Promise<boolean>;
  castDiscover: () => Promise<CastDeviceInfo[]>;
  castConnect: (
    device: CastDeviceInfo,
    syncContext?: CastSyncContext,
  ) => Promise<{ ok: boolean; device: CastDeviceInfo; castType?: 'exact' | 'tv90_app' }>;
  castSend: (cmd: RemoteCommand, arg?: string) => Promise<{ ok: boolean }>;
  castDisconnect: () => Promise<{ ok: boolean }>;
  onCastEvent: (cb: (payload: CastEventPayload) => void) => () => void;
  onWebviewContextMenu: (cb: (pos: { x: number; y: number }) => void) => () => void;
  kidsOfflineGetManifest: () => Promise<KidsOfflineManifest | null>;
  kidsOfflineGetStatus: () => Promise<KidsOfflineProgress | null>;
  kidsOfflineStartSync: (options?: { retryFailures?: boolean; cookiesFromBrowser?: string }) => Promise<{ ok: boolean; message?: string }>;
  kidsOfflineStopSync: () => Promise<{ ok: boolean }>;
  kidsOfflineOpenDir: () => Promise<boolean>;
  onKidsOfflineProgress: (cb: (payload: KidsOfflineProgress) => void) => () => void;
}

declare global {
  interface Window {
    tv90Desktop?: DesktopBridge;
    TV90_LISTA?: RawVideosLista;
    TV90_C90?: string[];
    TV90_AR?: Record<string, string>;
    TV90_CURTOS?: Record<string, number>;
    TV90_REMOVIDOS?: string[];
  }
}
