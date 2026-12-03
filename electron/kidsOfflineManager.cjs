const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DEFAULT_KIDS_DIR = '/run/media/marcos/ArquivosTB/Arquivos/Anos90/ModoKids';
const DEFAULT_TV90_DIR = '/run/media/marcos/ArquivosTB/Arquivos/Anos90/TV90';
const VIDEOS_LISTA_PATH = path.join(__dirname, '..', 'src', 'data', 'videos_lista.js');

const STAGE_DEFS = [
  { id: 1, label: '1. Catálogo TV 90 Completo' },
  { id: 2, label: '2. Verificação de Disco e Existentes' },
  { id: 3, label: '3. Download 720p (H.264 / AAC)' },
  { id: 4, label: '4. Metadados e Índice (kids-index.json)' },
  { id: 5, label: '5. Atalhos por Canal (por-canal/)' },
  { id: 6, label: '6. Validação Final e Resumo' },
];

function findYtDlpBinary() {
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', 'yt-dlp'),
    '/usr/local/bin/yt-dlp',
    '/usr/bin/yt-dlp',
    'yt-dlp',
  ];
  for (const c of candidates) {
    if (c === 'yt-dlp' || fs.existsSync(c)) return c;
  }
  return 'yt-dlp';
}

function sanitizeFilename(name) {
  return String(name || 'video')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u++;
  }
  return `${val.toFixed(u >= 2 ? 2 : 0)} ${units[u]}`;
}

function loadKidsCatalogItems(onlyKids = false) {
  const raw = fs.readFileSync(VIDEOS_LISTA_PATH, 'utf8');
  const sandbox = {};
  const fn = new Function('window', raw);
  fn(sandbox);

  const lista = sandbox.TV90_LISTA;
  const removed = new Set(Array.isArray(sandbox.TV90_REMOVIDOS) ? sandbox.TV90_REMOVIDOS : []);
  const byId = new Map();

  for (const [channelName, rows] of Object.entries(lista?.canais || {})) {
    for (const row of rows) {
      const id = row[0];
      const isKids = Boolean(row[3]);
      if ((onlyKids && !isKids) || !id || removed.has(id)) continue;
      if (!byId.has(id)) {
        byId.set(id, { videoId: id, channels: [channelName] });
      } else {
        const entry = byId.get(id);
        if (!entry.channels.includes(channelName)) {
          entry.channels.push(channelName);
        }
      }
    }
  }

  if (!onlyKids) {
    for (const id of Array.isArray(sandbox.TV90_C90) ? sandbox.TV90_C90 : []) {
      if (!id || removed.has(id)) continue;
      if (!byId.has(id)) {
        byId.set(id, { videoId: id, channels: ['CANAL 90'] });
      } else {
        const entry = byId.get(id);
        if (!entry.channels.includes('CANAL 90')) {
          entry.channels.push('CANAL 90');
        }
      }
    }
  }

  return Array.from(byId.values());
}

function safeReadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function safeWriteJson(filePath, data) {
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function getDiskStats(targetDir) {
  try {
    const checkDir = fs.existsSync(targetDir) ? targetDir : path.dirname(targetDir);
    const stat = fs.statfsSync(checkDir);
    const freeBytes = Number(stat.bavail) * Number(stat.bsize);
    const totalBytes = Number(stat.blocks) * Number(stat.bsize);
    return { freeBytes, totalBytes };
  } catch {
    return { freeBytes: 0, totalBytes: 0 };
  }
}

function getSystemTemperatures() {
  let cpuTempC = null;
  let hddTempC = null;
  let nvmeTempC = null;
  try {
    const hwmonRoot = '/sys/class/hwmon';
    if (fs.existsSync(hwmonRoot)) {
      for (const entry of fs.readdirSync(hwmonRoot)) {
        const dir = path.join(hwmonRoot, entry);
        const namePath = path.join(dir, 'name');
        const tempPath = path.join(dir, 'temp1_input');
        if (!fs.existsSync(namePath) || !fs.existsSync(tempPath)) continue;
        const name = fs.readFileSync(namePath, 'utf8').trim();
        const rawTemp = Number(fs.readFileSync(tempPath, 'utf8').trim());
        if (!Number.isFinite(rawTemp) || rawTemp <= 0) continue;
        const celsius = Math.round(rawTemp / 1000);
        if ((name === 'coretemp' || name === 'k10temp' || name === 'zenpower') && cpuTempC === null) {
          cpuTempC = celsius;
        } else if (name === 'drivetemp' && hddTempC === null) {
          hddTempC = celsius;
        } else if (name === 'nvme' && nvmeTempC === null) {
          nvmeTempC = celsius;
        }
      }
    }
  } catch {
    // ignore
  }
  return { cpuTempC, hddTempC, nvmeTempC };
}

function serveVideoFileWithRange(filePath, req, res, extraHeaders = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    res.writeHead(404, extraHeaders);
    res.end();
    return;
  }

  const total = stat.size;
  const rangeHeader = req.headers.range;
  const baseHeaders = {
    ...extraHeaders,
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };

  if (!rangeHeader) {
    res.writeHead(200, {
      ...baseHeaders,
      'Content-Length': String(total),
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.pipe(res);
    req.on('close', () => stream.destroy());
    return;
  }

  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader).trim());
  if (!match) {
    res.writeHead(416, {
      ...baseHeaders,
      'Content-Range': `bytes */${total}`,
    });
    res.end();
    return;
  }

  const start = match[1] ? Number(match[1]) : 0;
  const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;

  if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
    res.writeHead(416, {
      ...baseHeaders,
      'Content-Range': `bytes */${total}`,
    });
    res.end();
    return;
  }

  const chunkSize = end - start + 1;
  res.writeHead(206, {
    ...baseHeaders,
    'Content-Range': `bytes ${start}-${end}/${total}`,
    'Content-Length': String(chunkSize),
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath, { start, end });
  stream.pipe(res);
  req.on('close', () => stream.destroy());
}

class KidsOfflineManager {
  constructor(emitProgress, baseDir = process.env.TV90_OFFLINE_DIR || process.env.TV90_KIDS_DIR || DEFAULT_TV90_DIR) {
    this.emitProgress = emitProgress || (() => {});
    this.baseDir = baseDir;
    this.running = false;
    this.cancelRequested = false;
    this.activeChild = null;
    this.state = this.buildInitialState();
  }

  getPaths() {
    return {
      baseDir: this.baseDir,
      videosDir: path.join(this.baseDir, 'videos'),
      tempDir: path.join(this.baseDir, 'videos', '.tmp'),
      byChannelDir: path.join(this.baseDir, 'por-canal'),
      indexPath: path.join(this.baseDir, 'kids-index.json'),
      failuresPath: path.join(this.baseDir, 'kids-failures.json'),
    };
  }

  buildInitialState() {
    let totalUnique = 692;
    try {
      totalUnique = loadKidsCatalogItems().length;
    } catch {
      // ignore
    }
    const manifest = this.getManifest();
    return {
      running: false,
      finished: false,
      cancelled: false,
      error: '',
      baseDir: this.baseDir,
      currentStageId: 1,
      stages: STAGE_DEFS.map((s) => ({
        id: s.id,
        label: s.label,
        status: 'pending',
      })),
      totalUnique,
      completed: manifest.availableIds.length,
      downloaded: 0,
      skipped: manifest.availableIds.length,
      failed: Object.keys(manifest.failures).length,
      overallPercent: totalUnique > 0 ? Number(((manifest.availableIds.length / totalUnique) * 100).toFixed(1)) : 0,
      currentVideo: null,
      totalBytesOnDisk: manifest.totalBytesOnDisk,
      diskFreeBytes: getDiskStats(this.baseDir).freeBytes,
      diskTotalBytes: getDiskStats(this.baseDir).totalBytes,
      ...getSystemTemperatures(),
      startedAt: 0,
      logs: [],
    };
  }

  resolveOfflineVideoPath(videoId) {
    if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;
    const dirs = [this.baseDir, DEFAULT_KIDS_DIR];
    for (const dir of dirs) {
      const filePath = path.join(dir, 'videos', `${videoId}.mp4`);
      try {
        const st = fs.statSync(filePath);
        if (st.isFile() && st.size > 10240) {
          return filePath;
        }
      } catch {
        // not present
      }
    }
    return null;
  }

  getManifest() {
    const { videosDir, indexPath, failuresPath } = this.getPaths();
    const kidsIndex = safeReadJson(path.join(DEFAULT_KIDS_DIR, 'kids-index.json'), {});
    const ownIndex = safeReadJson(indexPath, {});
    const index = { ...kidsIndex, ...ownIndex };
    const failures = safeReadJson(failuresPath, {});
    const availableSet = new Set();
    let totalBytesOnDisk = 0;

    for (const dir of [DEFAULT_KIDS_DIR, this.baseDir]) {
      const vDir = path.join(dir, 'videos');
      if (!fs.existsSync(vDir)) continue;
      for (const file of fs.readdirSync(vDir)) {
        if (!file.endsWith('.mp4')) continue;
        const id = file.slice(0, -4);
        if (!/^[A-Za-z0-9_-]{11}$/.test(id)) continue;
        try {
          const st = fs.statSync(path.join(vDir, file));
          if (st.isFile() && st.size > 10240) {
            if (!availableSet.has(id)) {
              availableSet.add(id);
              totalBytesOnDisk += st.size;
            }
          }
        } catch {
          // ignore
        }
      }
    }
    const availableIds = Array.from(availableSet);

    return {
      baseDir: this.baseDir,
      availableIds,
      index,
      failures,
      totalBytesOnDisk,
      diskFreeBytes: getDiskStats(this.baseDir).freeBytes,
    };
  }

  getStatus() {
    if (!this.running && !this.state.startedAt) {
      this.state = this.buildInitialState();
    }
    return this.state;
  }

  appendLog(line) {
    const now = new Date();
    const ts = now.toTimeString().slice(0, 8);
    const entry = `[${ts}] ${line}`;
    this.state.logs = [...this.state.logs.slice(-149), entry];
  }

  setStage(stageId, statusMap = {}) {
    this.state.currentStageId = stageId;
    this.state.stages = STAGE_DEFS.map((s) => {
      if (statusMap[s.id]) return { ...s, status: statusMap[s.id] };
      if (s.id < stageId) return { ...s, status: 'done' };
      if (s.id === stageId) return { ...s, status: 'active' };
      return { ...s, status: 'pending' };
    });
  }

  publish() {
    const disk = getDiskStats(this.baseDir);
    const temps = getSystemTemperatures();
    this.state.diskFreeBytes = disk.freeBytes;
    this.state.diskTotalBytes = disk.totalBytes;
    this.state.cpuTempC = temps.cpuTempC;
    this.state.hddTempC = temps.hddTempC;
    this.state.nvmeTempC = temps.nvmeTempC;
    const doneCount = this.state.completed + this.state.failed;
    this.state.overallPercent =
      this.state.totalUnique > 0
        ? Math.min(100, Number(((doneCount / this.state.totalUnique) * 100).toFixed(1)))
        : 0;
    this.emitProgress({ ...this.state });
  }

  syncChannelSymlinks(catalogItems, index) {
    const { videosDir, byChannelDir } = this.getPaths();
    fs.mkdirSync(byChannelDir, { recursive: true });
    let created = 0;

    for (const item of catalogItems) {
      const videoFile = path.join(videosDir, `${item.videoId}.mp4`);
      if (!fs.existsSync(videoFile)) continue;
      const title = sanitizeFilename(index[item.videoId]?.title || item.videoId);

      for (const ch of item.channels) {
        const chDir = path.join(byChannelDir, ch);
        fs.mkdirSync(chDir, { recursive: true });
        const linkName = `${title} [${item.videoId}].mp4`;
        const linkPath = path.join(chDir, linkName);
        const relTarget = path.relative(chDir, videoFile);

        try {
          const existing = fs.lstatSync(linkPath);
          if (existing.isSymbolicLink() && fs.readlinkSync(linkPath) === relTarget) {
            continue;
          }
          fs.unlinkSync(linkPath);
        } catch {
          // does not exist
        }
        try {
          fs.symlinkSync(relTarget, linkPath);
          created++;
        } catch {
          // ignore symlink error
        }
      }
    }
    return created;
  }

  downloadSingleVideo(ytDlpBin, item, indexInQueue, totalQueue, options = {}) {
    const { videosDir, tempDir } = this.getPaths();
    const finalPath = path.join(videosDir, `${item.videoId}.mp4`);
    const infoJsonPath = path.join(tempDir, `${item.videoId}.info.json`);
    const partTemplate = path.join(tempDir, `${item.videoId}.%(ext)s`);
    const url = `https://www.youtube.com/watch?v=${item.videoId}`;

    const args = [
      '--newline',
      '--no-playlist',
      '--no-warnings',
      '--ignore-config',
      '--no-simulate',
      '--print',
      'before_dl:TV90TITLE|%(title)s',
      '--format',
      'bv*[vcodec^=avc1][height<=720]+ba[acodec^=mp4a]/b[ext=mp4][height<=720]/bv*[height<=720]+ba/b[height<=720]/b',
      '--merge-output-format',
      'mp4',
      '--postprocessor-args',
      'Merger+ffmpeg:-movflags +faststart',
      '--write-info-json',
      '--no-write-playlist-metafiles',
      '--retries',
      '3',
      '--fragment-retries',
      '3',
      '--concurrent-fragments',
      '8',
      '--js-runtimes',
      'node',
      '--remote-components',
      'ejs:github',
      '--progress-template',
      'download:TV90PROG|%(progress._percent_str)s|%(progress.speed)s|%(progress._eta_str)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s',
      '-o',
      partTemplate,
    ];

    const browser = options.cookiesFromBrowser !== undefined ? options.cookiesFromBrowser : 'chrome';
    if (browser) {
      args.push('--cookies-from-browser', browser);
    }

    args.push(url);

    return new Promise((resolve) => {
      const child = spawn(ytDlpBin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
      });
      this.activeChild = child;

      let stderrTail = '';
      let lastTitle = item.videoId;
      let lastEmit = 0;
      let prevBytes = 0;
      let prevTime = Date.now();

      const handleLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;

        if (trimmed.startsWith('TV90TITLE|')) {
          lastTitle = trimmed.slice('TV90TITLE|'.length).trim() || item.videoId;
          if (this.state.currentVideo && this.state.currentVideo.videoId === item.videoId) {
            this.state.currentVideo = {
              ...this.state.currentVideo,
              title: lastTitle,
            };
          }
          this.appendLog(`${item.videoId} (${item.channels.join('/')}) → ${lastTitle}`);
          this.publish();
          return;
        }

        if (trimmed.startsWith('TV90PROG|')) {
          const [, pctRaw, speedRaw, etaRaw, dlRaw, totRaw, estRaw] = trimmed.split('|');
          const pct = Number.parseFloat((pctRaw || '0').replace('%', '').trim()) || 0;
          const downloadedBytes = Number(dlRaw) || 0;
          const totalBytes = Number(totRaw) || Number(estRaw) || 0;
          const now = Date.now();
          let speedBps = Number(speedRaw);
          if (!Number.isFinite(speedBps) || speedBps <= 0) {
            const dt = (now - prevTime) / 1000;
            if (dt > 0.2 && downloadedBytes > prevBytes) {
              speedBps = (downloadedBytes - prevBytes) / dt;
            }
          }
          if (downloadedBytes > 0) {
            prevBytes = downloadedBytes;
            prevTime = now;
          }
          const speed = Number.isFinite(speedBps) && speedBps > 0 ? `${formatBytes(speedBps)}/s` : 'calculando...';
          const eta = (etaRaw || '').trim() || '--:--';

          this.state.currentVideo = {
            videoId: item.videoId,
            channels: item.channels,
            index: indexInQueue,
            total: totalQueue,
            title: lastTitle,
            percent: pct,
            speed,
            eta,
            downloadedBytes,
            totalBytes,
          };

          if (now - lastEmit > 250) {
            lastEmit = now;
            this.publish();
          }
          return;
        }

        if (trimmed.startsWith('[info]') && trimmed.includes('Downloading 1 format')) {
          this.appendLog(`${item.videoId} (${item.channels.join('/')}) → baixando 720p...`);
          this.publish();
        } else if (trimmed.startsWith('[Merger]') || trimmed.startsWith('[VideoRemuxer]')) {
          this.state.currentVideo = {
            ...(this.state.currentVideo || {}),
            videoId: item.videoId,
            channels: item.channels,
            index: indexInQueue,
            total: totalQueue,
            title: lastTitle,
            percent: 99.5,
            speed: 'ffmpeg',
            eta: '00:01',
          };
          this.appendLog(`${item.videoId} → mesclando MP4 (faststart)...`);
          this.publish();
        }
      };

      let stdoutBuf = '';
      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() || '';
        lines.forEach(handleLine);
      });

      child.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        stderrTail = (stderrTail + text).slice(-1000);
      });

      child.on('close', (code) => {
        if (this.activeChild === child) {
          this.activeChild = null;
        }

        if (this.cancelRequested) {
          resolve({ ok: false, cancelled: true, reason: 'Cancelado pelo usuário' });
          return;
        }

        const mergedCandidate = path.join(tempDir, `${item.videoId}.mp4`);
        if (code === 0 && fs.existsSync(mergedCandidate)) {
          fs.renameSync(mergedCandidate, finalPath);
          const stat = fs.statSync(finalPath);
          const info = safeReadJson(infoJsonPath, {});
          try {
            if (fs.existsSync(infoJsonPath)) fs.unlinkSync(infoJsonPath);
          } catch {
            // ignore
          }
          const meta = {
            videoId: item.videoId,
            file: `videos/${item.videoId}.mp4`,
            channels: item.channels,
            title: info.title || lastTitle,
            duration: Number(info.duration || 0),
            width: Number(info.width || 0),
            height: Number(info.height || 0),
            uploader: info.uploader || info.channel || '',
            sizeBytes: stat.size,
            downloadedAt: Date.now(),
          };
          resolve({ ok: true, meta, sizeBytes: stat.size });
          return;
        }

        try {
          if (fs.existsSync(infoJsonPath)) fs.unlinkSync(infoJsonPath);
        } catch {
          // ignore
        }

        const cleanErr =
          stderrTail
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(-1)[0] || `yt-dlp saiu com código ${code}`;
        resolve({ ok: false, cancelled: false, reason: cleanErr });
      });
    });
  }

  async startSync(options = {}) {
    if (this.running) return { ok: false, message: 'Sincronização já está em andamento.' };

    this.running = true;
    this.cancelRequested = false;
    this.state = {
      ...this.buildInitialState(),
      running: true,
      finished: false,
      cancelled: false,
      error: '',
      startedAt: Date.now(),
      logs: [],
    };

    try {
      const { baseDir, videosDir, tempDir, indexPath, failuresPath } = this.getPaths();

      // Etapa 1: Catálogo
      this.setStage(1);
      this.appendLog('Lendo catálogo Kids em src/data/videos_lista.js...');
      this.publish();

      const catalogItems = loadKidsCatalogItems();
      this.state.totalUnique = catalogItems.length;
      this.appendLog(`Catálogo carregado: ${catalogItems.length} vídeos únicos no Modo Kids.`);

      // Etapa 2: Disco e existentes
      this.setStage(2);
      this.appendLog(`Verificando destino: ${baseDir}`);
      fs.mkdirSync(videosDir, { recursive: true });
      fs.mkdirSync(tempDir, { recursive: true });

      const index = safeReadJson(indexPath, {});
      const failures = options.retryFailures ? {} : safeReadJson(failuresPath, {});
      let existingBytes = 0;
      let existingCount = 0;
      const queue = [];

      for (const item of catalogItems) {
        const existingPath = this.resolveOfflineVideoPath(item.videoId);
        if (existingPath) {
          const st = fs.statSync(existingPath);
          existingBytes += st.size;
          existingCount++;
          if (!index[item.videoId]) {
            index[item.videoId] = {
              videoId: item.videoId,
              file: `videos/${item.videoId}.mp4`,
              channels: item.channels,
              title: item.videoId,
              sizeBytes: st.size,
              downloadedAt: Math.floor(st.mtimeMs),
            };
          }
        } else if (!failures[item.videoId]) {
          queue.push(item);
        }
      }

      this.state.completed = existingCount;
      this.state.skipped = existingCount;
      this.state.failed = Object.keys(failures).length;
      this.state.totalBytesOnDisk = existingBytes;
      this.appendLog(
        `Já baixados: ${existingCount} (${formatBytes(existingBytes)}) • Pendentes: ${queue.length} • Falhas prévias: ${Object.keys(failures).length}`,
      );
      this.publish();

      // Etapa 3: Download 720p
      this.setStage(3);
      const ytDlpBin = findYtDlpBinary();
      const concurrency = Math.max(1, Math.min(8, Number(options.concurrency || 6)));
      this.appendLog(`Usando binário yt-dlp: ${ytDlpBin} (720p MP4 • ${concurrency}x paralelo • 8 fragmentos)`);
      this.publish();

      let nextQueueIdx = 0;
      let lastTmpSize = 0;
      let lastTmpTime = Date.now();
      const speedTimer = setInterval(() => {
        if (!this.running || !this.state.currentVideo) return;
        try {
          let curBytes = 0;
          if (fs.existsSync(tempDir)) {
            for (const f of fs.readdirSync(tempDir)) {
              if (f.endsWith('.part') || f.endsWith('.mp4') || f.endsWith('.webm') || f.endsWith('.m4a')) {
                curBytes += fs.statSync(path.join(tempDir, f)).size;
              }
            }
          }
          const now = Date.now();
          const dt = (now - lastTmpTime) / 1000;
          if (dt >= 0.8 && curBytes > lastTmpSize) {
            const bps = (curBytes - lastTmpSize) / dt;
            this.state.currentVideo = {
              ...this.state.currentVideo,
              speed: `${formatBytes(bps)}/s`,
              downloadedBytes: curBytes,
            };
            this.publish();
          }
          lastTmpSize = curBytes;
          lastTmpTime = now;
        } catch {
          // ignore
        }
      }, 1000);

      const runWorker = async () => {
        while (!this.cancelRequested) {
          const i = nextQueueIdx++;
          if (i >= queue.length) break;
          const item = queue[i];
          if (!this.state.currentVideo) {
            this.state.currentVideo = {
              videoId: item.videoId,
              channels: item.channels,
              index: i + 1,
              total: queue.length,
              title: item.videoId,
              percent: 0,
              speed: 'iniciando...',
              eta: '--:--',
              downloadedBytes: 0,
              totalBytes: 0,
            };
            this.publish();
          }

          const res = await this.downloadSingleVideo(ytDlpBin, item, i + 1, queue.length, options);
          if (res.cancelled) {
            this.appendLog(`Sincronização pausada em ${item.videoId}.`);
            break;
          }

          if (res.ok) {
            index[item.videoId] = res.meta;
            safeWriteJson(indexPath, index);
            this.state.completed++;
            this.state.downloaded++;
            this.state.totalBytesOnDisk += res.sizeBytes;
            this.appendLog(
              `✓ [${this.state.completed}/${this.state.totalUnique}] ${res.meta.title} (${formatBytes(res.sizeBytes)})`,
            );
          } else {
            failures[item.videoId] = {
              videoId: item.videoId,
              channels: item.channels,
              reason: res.reason,
              failedAt: Date.now(),
            };
            safeWriteJson(failuresPath, failures);
            this.state.failed = Object.keys(failures).length;
            this.appendLog(`✗ ${item.videoId} (${item.channels.join('/')}) → ${res.reason}`);
          }
          this.publish();
        }
      };

      try {
        await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
      } finally {
        clearInterval(speedTimer);
      }

      this.state.currentVideo = null;

      // Etapa 4: Índice
      this.setStage(4);
      safeWriteJson(indexPath, index);
      safeWriteJson(failuresPath, failures);
      this.appendLog(`Índice salvo em kids-index.json (${Object.keys(index).length} registros).`);
      this.publish();

      // Etapa 5: Symlinks por canal
      this.setStage(5);
      const linksCreated = this.syncChannelSymlinks(catalogItems, index);
      this.appendLog(`Atalhos em por-canal/: ${linksCreated} novos symlinks criados.`);
      this.publish();

      // Etapa 6: Validação final
      if (this.cancelRequested) {
        this.state.cancelled = true;
        this.state.running = false;
        this.setStage(3, { 1: 'done', 2: 'done', 3: 'pending', 4: 'done', 5: 'done', 6: 'pending' });
        this.appendLog('Processo pausado com segurança. Você pode retomar a qualquer momento.');
      } else {
        this.setStage(6);
        this.state.stages = STAGE_DEFS.map((s) => ({ ...s, status: 'done' }));
        this.state.finished = true;
        this.state.running = false;
        this.appendLog(
          `Concluído! ${this.state.completed}/${this.state.totalUnique} vídeos prontos offline (${formatBytes(this.state.totalBytesOnDisk)}).`,
        );
      }

      this.publish();
      return { ok: true };
    } catch (err) {
      this.state.running = false;
      this.state.error = err?.message || String(err);
      this.appendLog(`ERRO FATAL: ${this.state.error}`);
      this.publish();
      return { ok: false, error: this.state.error };
    } finally {
      this.running = false;
    }
  }

  stopSync() {
    if (!this.running) return { ok: false };
    this.cancelRequested = true;
    this.appendLog('Solicitando pausa após finalizar operação atual...');
    if (this.activeChild) {
      try {
        this.activeChild.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    this.publish();
    return { ok: true };
  }
}

module.exports = {
  DEFAULT_KIDS_DIR,
  KidsOfflineManager,
  serveVideoFileWithRange,
  loadKidsCatalogItems,
  formatBytes,
};
