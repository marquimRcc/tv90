#!/usr/bin/env node
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { exec } = require('node:child_process');
const { DEFAULT_KIDS_DIR, formatBytes, loadKidsCatalogItems } = require('../electron/kidsOfflineManager.cjs');

const TASK_LOG_PATH =
  process.env.TV90_TASK_LOG ||
  '/home/marcos/.gemini/antigravity/brain/3db10868-653d-4ad4-8792-8cc29e859894/.system_generated/tasks/task-280.log';
const PORT = Number(process.env.TV90_WATCH_PORT || 4390);
const TOTAL_UNIQUE = loadKidsCatalogItems().length;

let lastPartName = '';
let lastPartSize = 0;
let lastPartTime = Date.now();
let lastSpeedStr = 'calculando...';

function getCpuTemp() {
  try {
    for (const entry of fs.readdirSync('/sys/class/hwmon')) {
      const dir = path.join('/sys/class/hwmon', entry);
      const n = fs.readFileSync(path.join(dir, 'name'), 'utf8').trim();
      if (n === 'coretemp' || n === 'k10temp' || n === 'zenpower') {
        const raw = Number(fs.readFileSync(path.join(dir, 'temp1_input'), 'utf8').trim());
        if (Number.isFinite(raw) && raw > 0) return Math.round(raw / 1000);
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function getDiskFreeBytes(targetDir) {
  try {
    const st = fs.statfsSync(targetDir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return 0;
  }
}

function collectStatus() {
  const videosDir = path.join(DEFAULT_KIDS_DIR, 'videos');
  const tmpDir = path.join(videosDir, '.tmp');
  const indexPath = path.join(DEFAULT_KIDS_DIR, 'kids-index.json');
  const failuresPath = path.join(DEFAULT_KIDS_DIR, 'kids-failures.json');

  let completedCount = 0;
  let totalBytes = 0;
  if (fs.existsSync(videosDir)) {
    for (const f of fs.readdirSync(videosDir)) {
      if (!f.endsWith('.mp4')) continue;
      try {
        const st = fs.statSync(path.join(videosDir, f));
        if (st.isFile() && st.size > 10240) {
          completedCount++;
          totalBytes += st.size;
        }
      } catch {
        // ignore
      }
    }
  }

  let index = {};
  let failures = {};
  try {
    if (fs.existsSync(indexPath)) index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  } catch {}
  try {
    if (fs.existsSync(failuresPath)) failures = JSON.parse(fs.readFileSync(failuresPath, 'utf8'));
  } catch {}

  const failedCount = Object.keys(failures).length;

  let activePartFile = '';
  let activePartBytes = 0;
  if (fs.existsSync(tmpDir)) {
    for (const f of fs.readdirSync(tmpDir)) {
      if (f.endsWith('.part') || f.endsWith('.mp4') || f.endsWith('.webm') || f.endsWith('.m4a')) {
        try {
          const st = fs.statSync(path.join(tmpDir, f));
          if (st.size >= activePartBytes) {
            activePartBytes = st.size;
            activePartFile = f;
          }
        } catch {}
      }
    }
  }

  const now = Date.now();
  if (activePartFile) {
    if (activePartFile === lastPartName) {
      const dt = (now - lastPartTime) / 1000;
      if (dt >= 0.8) {
        const delta = activePartBytes - lastPartSize;
        if (delta > 0) {
          lastSpeedStr = `${formatBytes(delta / dt)}/s`;
        }
        lastPartSize = activePartBytes;
        lastPartTime = now;
      }
    } else {
      lastPartName = activePartFile;
      lastPartSize = activePartBytes;
      lastPartTime = now;
      lastSpeedStr = 'iniciando...';
    }
  } else {
    lastPartName = '';
    lastPartSize = 0;
    lastSpeedStr = 'processando...';
  }

  let logLines = [];
  let currentId = '';
  let taskFinished = false;
  if (fs.existsSync(TASK_LOG_PATH)) {
    const raw = fs.readFileSync(TASK_LOG_PATH, 'utf8');
    const parts = raw.split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean);
    logLines = parts.slice(-40);
    for (let i = parts.length - 1; i >= 0; i--) {
      const m = /\)\s+([A-Za-z0-9_-]{11})\s+/.exec(parts[i]);
      if (m) {
        currentId = m[1];
        break;
      }
    }
    if (parts.some((l) => l.startsWith('Finalizado:'))) {
      taskFinished = true;
    }
  }

  const recentCompleted = Object.values(index)
    .sort((a, b) => (b.downloadedAt || 0) - (a.downloadedAt || 0))
    .slice(0, 8)
    .map((item) => `✓ ${item.title || item.videoId} (${formatBytes(item.sizeBytes || 0)}) [${(item.channels || []).join('/')}]`);

  const percent = TOTAL_UNIQUE > 0 ? Math.min(100, Number((((completedCount + failedCount) / TOTAL_UNIQUE) * 100).toFixed(1))) : 0;

  return {
    totalUnique: TOTAL_UNIQUE,
    completedCount,
    failedCount,
    percent,
    totalBytes,
    diskFreeBytes: getDiskFreeBytes(DEFAULT_KIDS_DIR),
    cpuTempC: getCpuTemp(),
    currentId,
    activePartFile,
    activePartBytes,
    speed: lastSpeedStr,
    taskFinished,
    recentCompleted,
    logLines,
    baseDir: DEFAULT_KIDS_DIR,
  };
}

const HTML = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>TV 90 — Progresso ao Vivo (task-280)</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #141414; color: #e5e7eb; font-family: Inter, system-ui, sans-serif; padding: 18px; }
  .win { max-width: 900px; margin: 0 auto; background: #161616; border: 1px solid #2b2b2b; border-radius: 10px; padding: 18px 20px; display: flex; flex-direction: column; gap: 14px; }
  .head { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .title { margin: 0; font-size: 19px; color: #f8fafc; }
  .sub { margin: 3px 0 0; font-size: 12px; color: #22d3ee; }
  .badge { font-size: 11px; padding: 4px 10px; border-radius: 999px; background: rgba(34,197,94,.14); color: #4ade80; border: 1px solid rgba(34,197,94,.35); font-weight: 600; }
  .card { background: #1d1d1d; border: 1px solid #2d2d2d; border-radius: 8px; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
  .pct { font-size: 22px; font-weight: 700; color: #00e5ff; font-variant-numeric: tabular-nums; }
  .track { width: 100%; height: 18px; background: #0e0e0e; border: 1px solid #2a2a2a; border-radius: 4px; overflow: hidden; }
  .fill { height: 100%; background: #00e5ff; transition: width .3s ease; }
  .cur { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; font-size: 12px; color: #cbd5e1; }
  .cur strong { color: #00e5ff; }
  .lbl { font-size: 11px; font-weight: 700; letter-spacing: .05em; color: #9ca3af; }
  .box { background: #0d0d0d; border: 1px solid #262626; border-radius: 6px; padding: 10px 12px; font-family: ui-monospace, monospace; font-size: 12px; line-height: 1.5; max-height: 220px; overflow-y: auto; color: #cbd5e1; }
  .ok { color: #4ade80; }
  .foot { display: flex; justify-content: space-between; font-size: 12px; color: #9ca3af; border-top: 1px solid #262626; padding-top: 10px; flex-wrap: wrap; gap: 8px; }
</style>
</head>
<body>
<div class="win">
  <div class="head">
    <div>
      <h1 class="title">TV 90 — Download Modo Kids 720p (Em Andamento)</h1>
      <p class="sub" id="dest"></p>
    </div>
    <span class="badge" id="statusBadge">BAIXANDO AO VIVO</span>
  </div>
  <div class="card">
    <div class="top">
      <div>
        <div style="font-size:15px;font-weight:700" id="stageText">Sincronizando Modo Kids...</div>
        <div style="font-size:12px;color:#9ca3af;margin-top:3px" id="countsText"></div>
      </div>
      <div class="pct" id="pctText">0.0%</div>
    </div>
    <div class="track"><div class="fill" id="barFill" style="width:0%"></div></div>
    <div class="cur">
      <span id="curVideo">Aguardando...</span>
      <span id="curSpeed"></span>
    </div>
  </div>
  <div>
    <div class="lbl" style="margin-bottom:6px">ÚLTIMOS VÍDEOS CONCLUÍDOS:</div>
    <div class="box" id="recentBox"></div>
  </div>
  <div>
    <div class="lbl" style="margin-bottom:6px">LOG AO VIVO DO PROCESSO (task-280):</div>
    <div class="box" id="logBox"></div>
  </div>
  <div class="foot">
    <span id="diskMeta"></span>
    <span>Atualização automática a cada 1s</span>
  </div>
</div>
<script>
function fmt(b){if(!b||b<=0)return'0 B';const u=['B','KB','MB','GB','TB'];let i=0;while(b>=1024&&i<u.length-1){b/=1024;i++}return b.toFixed(i>=2?2:0)+' '+u[i]}
async function tick(){
  try{
    const r = await fetch('/api/status');
    const d = await r.json();
    document.getElementById('dest').textContent = 'Destino: ' + d.baseDir;
    document.getElementById('pctText').textContent = d.percent.toFixed(1) + '%';
    document.getElementById('barFill').style.width = d.percent + '%';
    document.getElementById('countsText').textContent = d.completedCount + ' / ' + d.totalUnique + ' vídeos prontos • ' + fmt(d.totalBytes) + ' em disco' + (d.failedCount ? ' • ' + d.failedCount + ' falhas' : '');
    document.getElementById('stageText').textContent = d.taskFinished ? 'Download em lote concluído!' : '3. Download 720p (H.264 / AAC) em execução';
    document.getElementById('statusBadge').textContent = d.taskFinished ? 'CONCLUÍDO' : 'BAIXANDO AO VIVO';
    document.getElementById('curVideo').innerHTML = 'Vídeo atual: <strong>' + (d.currentId || '...') + '</strong>' + (d.activePartFile ? ' (' + fmt(d.activePartBytes) + ' baixados no arquivo atual)' : '');
    document.getElementById('curSpeed').innerHTML = 'Velocidade: <strong>' + d.speed + '</strong>';
    document.getElementById('diskMeta').textContent = 'ext4 • ' + fmt(d.diskFreeBytes) + ' livres' + (d.cpuTempC != null ? ' • CPU ' + d.cpuTempC + '°C' : '');
    document.getElementById('recentBox').innerHTML = d.recentCompleted.map(l => '<div class="ok">' + l + '</div>').join('') || '<div>Nenhum recente ainda...</div>';
    const lb = document.getElementById('logBox');
    lb.innerHTML = d.logLines.map(l => '<div>' + l + '</div>').join('');
    lb.scrollTop = lb.scrollHeight;
  }catch{}
}
tick();
setInterval(tick, 1000);
</script>
</body>
</html>`;

const server = http.createServer((req, res) => {
  if ((req.url || '/').startsWith('/api/status')) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(collectStatus()));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(HTML);
});

server.listen(PORT, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${PORT}/`;
  console.log(`Monitor ao vivo disponível em ${url}`);
  if (process.argv.includes('--open')) {
    exec(`xdg-open "${url}" >/dev/null 2>&1 || true`);
  }
});
