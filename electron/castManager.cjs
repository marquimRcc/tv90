const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const util = require('node:util');
const { execFile } = require('node:child_process');
const mdnsFactory = require('multicast-dns');
const { Client, Application, DefaultMediaReceiver, JsonController } = require('castv2-client');
const { serveVideoFileWithRange } = require('./kidsOfflineManager.cjs');

const TV90_APP_ID = '51F1CFC5';
const TV90_NAMESPACE = 'urn:x-cast:br.com.tv90';
const CAST_LOG_FILE = path.join(__dirname, '..', 'cast-debug.log');

function castLog(msg, extra) {
  const line = `[${new Date().toISOString()}] ${msg}${extra !== undefined ? ' ' + JSON.stringify(extra) : ''}\n`;
  try {
    fs.appendFileSync(CAST_LOG_FILE, line);
  } catch {
    // ignore
  }
}
// Portas já liberadas no firewalld local (serviço kdeconnect 1714-1764 + 1745)
const PREFERRED_MEDIA_PORTS = [
  1746, 1747, 1748, 1749, 1750, 1751, 1752, 1753, 1754, 1755, 1756, 1757, 1758, 1759, 1760, 1761,
  1762, 1763, 1764, 1745, 0,
];

function Tv90CastApp(client, session) {
  Application.call(this, client, session);
  this.tv90 = this.createController(JsonController, TV90_NAMESPACE);
  this.tv90.on('message', (data) => {
    this.emit('tv90Message', data);
  });
}

util.inherits(Tv90CastApp, Application);
Tv90CastApp.APP_ID = TV90_APP_ID;

Tv90CastApp.prototype.sendCmd = function sendCmd(cmd, arg) {
  const payload = arg !== undefined && arg !== null ? { cmd, arg: String(arg) } : { cmd };
  this.tv90.send(payload);
};

function findExecutable(candidates) {
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return candidates[candidates.length - 1];
}

function getYtDlpPath() {
  return findExecutable([
    process.env.YTDLP_PATH,
    path.join(os.homedir(), '.local', 'bin', 'yt-dlp'),
    '/usr/local/bin/yt-dlp',
    '/usr/bin/yt-dlp',
    'yt-dlp',
  ]);
}

function getNodePath() {
  return findExecutable([
    process.env.NODE_PATH_BIN,
    '/usr/bin/node',
    '/usr/local/bin/node',
    path.join(os.homedir(), '.local', 'bin', 'node'),
    'node',
  ]);
}

function getLocalLanIp() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const list of Object.values(ifaces)) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) {
        candidates.push(info.address);
      }
    }
  }
  const preferred = candidates.find(
    (ip) => ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip),
  );
  return preferred || candidates[0] || '127.0.0.1';
}

function extractDirectStream(videoId) {
  return new Promise((resolve, reject) => {
    const ytdlp = getYtDlpPath();
    const nodeBin = getNodePath();
    const args = [
      '--no-playlist',
      '--no-warnings',
      '--js-runtimes',
      `node:${nodeBin}`,
      '--extractor-args',
      'youtube:player_client=default,android',
      '-f',
      '18/best[ext=mp4][vcodec^=avc1][acodec!=none][protocol^=http]/best[ext=mp4][vcodec!=none][acodec!=none][protocol^=http]/best[vcodec!=none][acodec!=none][protocol^=http]',
      '-J',
      `https://www.youtube.com/watch?v=${videoId}`,
    ];

    execFile(ytdlp, args, { maxBuffer: 8 * 1024 * 1024, timeout: 25000 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error((stderr || err.message || 'Falha ao extrair stream do vídeo').trim()));
        return;
      }
      try {
        const info = JSON.parse(stdout);
        if (!info.url) {
          reject(new Error('URL direta de vídeo não encontrada pelo yt-dlp.'));
          return;
        }
        const ext = info.ext || 'mp4';
        const contentType = ext === 'webm' ? 'video/webm' : 'video/mp4';
        resolve({
          url: info.url,
          headers: info.http_headers || {},
          title: info.title || 'TV 90',
          duration: Number(info.duration || 0),
          ext,
          contentType,
        });
      } catch (parseErr) {
        reject(new Error(`Erro ao ler saída do yt-dlp: ${parseErr.message}`));
      }
    });
  });
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Range, Content-Type, Accept, Origin',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
};

function proxyUpstreamRequest(streamEntry, clientReq, clientRes, targetUrl = streamEntry.url, redirects = 0) {
  const parsed = new URL(targetUrl);
  const transport = parsed.protocol === 'https:' ? https : http;
  const reqHeaders = { ...streamEntry.headers };
  if (clientReq.headers.range) {
    reqHeaders.Range = clientReq.headers.range;
  }

  const upstreamReq = transport.request(
    parsed,
    {
      method: clientReq.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: reqHeaders,
    },
    (upstreamRes) => {
      const status = upstreamRes.statusCode || 200;
      if ([301, 302, 303, 307, 308].includes(status) && upstreamRes.headers.location && redirects < 3) {
        upstreamRes.resume();
        proxyUpstreamRequest(streamEntry, clientReq, clientRes, upstreamRes.headers.location, redirects + 1);
        return;
      }

      const outHeaders = {
        ...CORS_HEADERS,
        'Content-Type': upstreamRes.headers['content-type'] || streamEntry.contentType || 'video/mp4',
        'Accept-Ranges': upstreamRes.headers['accept-ranges'] || 'bytes',
        'Cache-Control': 'no-store',
      };
      if (upstreamRes.headers['content-length']) {
        outHeaders['Content-Length'] = upstreamRes.headers['content-length'];
      }
      if (upstreamRes.headers['content-range']) {
        outHeaders['Content-Range'] = upstreamRes.headers['content-range'];
      }

      clientRes.writeHead(status, outHeaders);
      if (clientReq.method === 'HEAD') {
        upstreamRes.resume();
        clientRes.end();
        return;
      }

      upstreamRes.pipe(clientRes);
      clientReq.on('close', () => {
        upstreamRes.destroy();
      });
    },
  );

  upstreamReq.on('error', () => {
    if (!clientRes.headersSent) {
      clientRes.writeHead(502, CORS_HEADERS);
    }
    clientRes.end();
  });

  upstreamReq.end();
}

function parseTxtRecords(dataList) {
  const map = {};
  for (const item of dataList || []) {
    const str = Buffer.isBuffer(item) ? item.toString('utf8') : String(item);
    const eq = str.indexOf('=');
    if (eq > 0) {
      map[str.slice(0, eq)] = str.slice(eq + 1);
    }
  }
  return map;
}

function discoverCastDevices(timeoutMs = 2500) {
  return new Promise((resolve) => {
    const mdns = mdnsFactory();
    const srvByName = new Map();
    const ipByHost = new Map();
    const txtByName = new Map();

    const finish = () => {
      try {
        mdns.destroy();
      } catch {
        // ignore
      }
      const devices = new Map();
      for (const [serviceName, srv] of srvByName.entries()) {
        const host = ipByHost.get(srv.target) || srv.target;
        if (!host) continue;
        const txt = txtByName.get(serviceName) || {};
        const friendly = txt.fn || serviceName.replace(/\._googlecast\._tcp\.local\.?$/, '');
        const id = txt.id || `${host}:${srv.port}`;
        devices.set(id, {
          id,
          name: friendly,
          model: txt.md || 'Chromecast / Google TV',
          host,
          port: srv.port || 8009,
        });
      }
      resolve(Array.from(devices.values()));
    };

    mdns.on('response', (packet) => {
      const records = [...(packet.answers || []), ...(packet.additionals || [])];
      for (const rec of records) {
        if (rec.type === 'SRV' && rec.name.includes('_googlecast._tcp')) {
          srvByName.set(rec.name, rec.data);
        } else if (rec.type === 'TXT' && rec.name.includes('_googlecast._tcp')) {
          txtByName.set(rec.name, parseTxtRecords(rec.data));
        } else if (rec.type === 'A' && rec.data) {
          ipByHost.set(rec.name, rec.data);
        }
      }
    });

    mdns.query({
      questions: [{ name: '_googlecast._tcp.local', type: 'PTR' }],
    });

    setTimeout(finish, timeoutMs);
  });
}

function listenOnPreferredPort(server) {
  return new Promise((resolve, reject) => {
    let idx = 0;
    const tryNext = () => {
      if (idx >= PREFERRED_MEDIA_PORTS.length) {
        reject(new Error('Nenhuma porta disponível para servidor de mídia Cast.'));
        return;
      }
      const port = PREFERRED_MEDIA_PORTS[idx++];
      const onError = (err) => {
        server.removeListener('listening', onListening);
        if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
          tryNext();
        } else {
          reject(err);
        }
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve(server.address().port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '0.0.0.0');
    };
    tryNext();
  });
}

class CastSessionManager {
  constructor(emitEvent, kidsOfflineManager = null) {
    this.emitEvent = emitEvent;
    this.kidsOfflineManager = kidsOfflineManager;
    this.client = null;
    this.app = null;
    this.device = null;
    this.castType = null;
    this.mediaServer = null;
    this.mediaPort = 0;
    this.activeStreams = new Map();
    this.currentVolume = 0.8;
    this.currentMuted = false;
    this.currentMeta = null;
    this.currentToken = '';
    this.finishedToken = '';
    this.tv90Synced = false;
  }

  async ensureMediaServer() {
    if (this.mediaServer && this.mediaPort) return this.mediaPort;
    const server = http.createServer((req, res) => {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...CORS_HEADERS, 'Access-Control-Max-Age': '86400' });
        res.end();
        return;
      }
      const cleanPath = (req.url || '/').split('?')[0];
      const m = /^\/cast-media\/([a-f0-9]+)\.(?:mp4|webm)$/i.exec(cleanPath);
      const streamEntry = m ? this.activeStreams.get(m[1]) : null;
      if (!streamEntry) {
        res.writeHead(404, CORS_HEADERS);
        res.end();
        return;
      }
      if (streamEntry.type === 'local' && streamEntry.filePath) {
        serveVideoFileWithRange(streamEntry.filePath, req, res, CORS_HEADERS);
        return;
      }
      proxyUpstreamRequest(streamEntry, req, res);
    });
    const port = await listenOnPreferredPort(server);
    this.mediaServer = server;
    this.mediaPort = port;
    return port;
  }

  async connect(device, syncContext = {}) {
    const castType = syncContext.castType === 'tv90_app' || !syncContext.videoId ? 'tv90_app' : 'exact';
    castLog('connect()', { host: device?.host, castType, videoId: syncContext.videoId, ch: syncContext.channelNumber });

    // Reutiliza sessão DefaultMediaReceiver já conectada no mesmo aparelho
    if (
      castType === 'exact' &&
      this.client &&
      this.app &&
      this.castType === 'exact' &&
      this.device?.host === device.host
    ) {
      try {
        return await this.loadIntoActivePlayer(device, syncContext);
      } catch (err) {
        castLog('loadIntoActivePlayer failed, reconnecting', { err: err?.message || String(err) });
      }
    }

    // Reutiliza sessão TV 90 oficial já conectada no mesmo aparelho
    if (
      castType === 'tv90_app' &&
      this.client &&
      this.app &&
      this.castType === 'tv90_app' &&
      this.device?.host === device.host &&
      this.tv90Synced
    ) {
      this.applyTv90ChannelSync(this.app, syncContext);
      return { ok: true, device, castType: 'tv90_app' };
    }

    const hadSession = Boolean(this.client || this.app);
    this.disconnect(true);
    if (hadSession) {
      await new Promise((r) => setTimeout(r, 350));
    }

    this.castType = castType;
    this.device = device;

    if (castType === 'exact') {
      return this.connectExactMedia(device, syncContext);
    }
    return this.connectTv90App(device, syncContext);
  }

  async prepareStreamMedia(syncContext) {
    const localFilePath = this.kidsOfflineManager?.resolveOfflineVideoPath(syncContext.videoId);
    const localMeta = localFilePath ? this.kidsOfflineManager?.getManifest()?.index?.[syncContext.videoId] : null;
    const stream = localFilePath
      ? {
          type: 'local',
          filePath: localFilePath,
          ext: 'mp4',
          contentType: 'video/mp4',
          title: localMeta?.title || syncContext.title || `TV 90 (${syncContext.videoId})`,
          duration: Number(localMeta?.duration || 0),
        }
      : await extractDirectStream(syncContext.videoId);
    const port = await this.ensureMediaServer();
    const lanIp = getLocalLanIp();
    const token = crypto.randomBytes(12).toString('hex');
    this.activeStreams.clear();
    this.activeStreams.set(token, stream);
    this.currentToken = token;
    this.finishedToken = '';
    this.currentMeta = {
      videoId: syncContext.videoId,
      channelNumber: syncContext.channelNumber,
      channelName: syncContext.channelName,
      title: syncContext.title || stream.title,
    };

    const mediaUrl = `http://${lanIp}:${port}/cast-media/${token}.${stream.ext === 'webm' ? 'webm' : 'mp4'}`;
    const chNum = syncContext.channelNumber ? String(syncContext.channelNumber).padStart(2, '0') : '';
    const chLabel = chNum && syncContext.channelName ? `CH ${chNum} ${syncContext.channelName} • TV 90` : 'TV 90';

    const media = {
      contentId: mediaUrl,
      contentType: stream.contentType || 'video/mp4',
      streamType: 'BUFFERED',
      duration: stream.duration > 0 ? stream.duration : undefined,
      metadata: {
        type: 0,
        metadataType: 0,
        title: this.currentMeta.title,
        subtitle: chLabel,
      },
    };
    const startAt = Math.max(0, Math.floor(Number(syncContext.currentTime || 0)));
    return { stream, media, startAt, token };
  }

  attachExactPlayerListeners(client, player, device) {
    player.on('status', (status) => {
      if (this.client !== client || this.app !== player) return;
      const meta = this.currentMeta || {};
      castLog('player status', { playerState: status.playerState, idleReason: status.idleReason, videoId: meta.videoId });

      if (status.playerState === 'IDLE' && status.idleReason === 'ERROR') {
        this.emitEvent({
          status: 'error',
          castType: 'exact',
          device,
          playerState: 'ERROR',
          error: 'A TV não conseguiu reproduzir o fluxo de mídia (verifique firewall/rede na porta local).',
        });
        return;
      }

      if (status.playerState === 'IDLE' && status.idleReason === 'FINISHED') {
        if (this.finishedToken === this.currentToken) return;
        this.finishedToken = this.currentToken;
      }

      this.emitEvent({
        status: 'connected',
        castType: 'exact',
        device,
        playerState: status.playerState,
        state: {
          videoId: meta.videoId,
          ch: meta.channelNumber,
          name: meta.channelName,
          title: meta.title,
          currentTime: status.currentTime,
          idleReason: status.idleReason,
        },
      });
    });

    player.on('close', () => {
      if (this.client !== client || this.app !== player) return;
      this.app = null;
      this.emitEvent({ status: 'idle' });
    });
  }

  async loadIntoActivePlayer(device, syncContext) {
    const activeClient = this.client;
    const activePlayer = this.app;
    this.emitEvent({ status: 'connecting', castType: 'exact', device });
    const { media, startAt } = await this.prepareStreamMedia(syncContext);
    const meta = this.currentMeta || {};

    return new Promise((resolve, reject) => {
      if (this.client !== activeClient || this.app !== activePlayer) {
        reject(new Error('Sessão Cast substituída'));
        return;
      }
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        reject(new Error('Timeout ao carregar novo vídeo na sessão Cast'));
      }, 8000);

      activePlayer.load(media, { autoplay: true, currentTime: startAt }, (loadErr, status) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (loadErr) {
          reject(loadErr);
          return;
        }
        this.emitEvent({
          status: 'connected',
          castType: 'exact',
          device,
          playerState: status?.playerState || 'BUFFERING',
          state: {
            videoId: meta.videoId,
            ch: meta.channelNumber,
            name: meta.channelName,
            title: meta.title,
            currentTime: startAt,
          },
        });
        resolve({ ok: true, device, castType: 'exact' });
      });
    });
  }

  async connectExactMedia(device, syncContext) {
    this.emitEvent({ status: 'connecting', castType: 'exact', device });
    const { media, startAt } = await this.prepareStreamMedia(syncContext);
    const meta = this.currentMeta || {};

    return new Promise((resolve, reject) => {
      const client = new Client();
      this.client = client;
      let settled = false;

      const fail = (err) => {
        if (settled) return;
        settled = true;
        if (this.client === client) {
          this.disconnect();
        }
        this.emitEvent({ status: 'error', error: err.message || String(err) });
        reject(err);
      };

      client.on('error', (err) => {
        if (this.client !== client) return;
        this.emitEvent({ status: 'error', error: err.message || String(err) });
        if (!settled) fail(err);
      });

      client.on('close', () => {
        if (this.client !== client) return;
        this.client = null;
        this.app = null;
        this.emitEvent({ status: 'idle' });
      });

      client.connect({ host: device.host, port: device.port || 8009 }, () => {
        if (this.client !== client) return;
        client.getVolume((_vErr, vol) => {
          if (vol && typeof vol.level === 'number') this.currentVolume = vol.level;
          if (vol && typeof vol.muted === 'boolean') this.currentMuted = vol.muted;
        });

        client.launch(DefaultMediaReceiver, (err, player) => {
          if (this.client !== client) return;
          if (err || !player) {
            fail(err || new Error('Falha ao iniciar player no Chromecast'));
            return;
          }
          this.app = player;
          this.attachExactPlayerListeners(client, player, device);

          player.load(media, { autoplay: true, currentTime: startAt }, (loadErr, status) => {
            if (this.client !== client) return;
            if (loadErr) {
              fail(loadErr);
              return;
            }
            settled = true;
            this.emitEvent({
              status: 'connected',
              castType: 'exact',
              device,
              playerState: status?.playerState || 'BUFFERING',
              state: {
                videoId: meta.videoId,
                ch: meta.channelNumber,
                name: meta.channelName,
                title: meta.title,
                currentTime: startAt,
              },
            });
            resolve({ ok: true, device, castType: 'exact' });
          });
        });
      });
    });
  }

  applyTv90ChannelSync(app, syncContext) {
    const modeMap = {
      PADRAO: 'mode-padrao',
      AOVIVO: 'mode-aovivo',
      KIDS: 'mode-kids',
      MUSICA: 'mode-musica',
    };
    const shortcut = syncContext.mode ? modeMap[syncContext.mode] : null;
    if (shortcut) {
      setTimeout(() => {
        try {
          if (this.app === app) app.sendCmd('shortcut', shortcut);
        } catch {
          // ignore
        }
      }, 200);
    }

    if (syncContext.channelNumber) {
      const digits = String(syncContext.channelNumber).split('');
      digits.forEach((d, idx) => {
        setTimeout(() => {
          try {
            if (this.app === app) app.sendCmd('digit', d);
          } catch {
            // ignore
          }
        }, 900 + idx * 180);
      });
    }
  }

  connectTv90App(device, syncContext) {
    return new Promise((resolve, reject) => {
      const client = new Client();
      this.client = client;
      this.tv90Synced = false;
      let settled = false;
      let synced = false;
      let powerSent = false;

      const fail = (err) => {
        if (settled) return;
        settled = true;
        if (this.client === client) {
          this.disconnect();
        }
        this.emitEvent({ status: 'error', error: err.message || String(err) });
        reject(err);
      };

      const applySync = (app) => {
        if (synced || this.app !== app) return;
        synced = true;
        this.tv90Synced = true;
        this.applyTv90ChannelSync(app, syncContext);
      };

      client.on('error', (err) => {
        if (this.client !== client) return;
        this.emitEvent({ status: 'error', error: err.message || String(err) });
        if (!settled) fail(err);
      });

      this.emitEvent({ status: 'connecting', castType: 'tv90_app', device });

      client.connect({ host: device.host, port: device.port || 8009 }, () => {
        if (this.client !== client) return;
        client.launch(Tv90CastApp, (err, app) => {
          if (this.client !== client) return;
          if (err || !app) {
            fail(err || new Error('Falha ao iniciar receptor TV 90 no Chromecast'));
            return;
          }
          this.app = app;

          app.on('tv90Message', (msg) => {
            if (this.client !== client || this.app !== app) return;
            if (!msg || !msg.state) return;
            this.emitEvent({ status: 'connected', castType: 'tv90_app', device, state: msg.state });

            if (!msg.state.powered && !powerSent) {
              powerSent = true;
              setTimeout(() => {
                try {
                  if (this.app === app) app.sendCmd('power');
                } catch {
                  // ignore
                }
              }, 300);
              return;
            }

            if (msg.state.powered && !synced) {
              setTimeout(() => applySync(app), 3800);
            }
          });

          app.on('close', () => {
            if (this.client !== client || this.app !== app) return;
            this.app = null;
            this.tv90Synced = false;
            this.emitEvent({ status: 'idle' });
          });

          settled = true;
          this.emitEvent({ status: 'connected', castType: 'tv90_app', device });
          app.sendCmd('hello');

          setTimeout(() => {
            if (!synced && this.app === app) applySync(app);
          }, 6500);

          resolve({ ok: true, device, castType: 'tv90_app' });
        });
      });
    });
  }

  sendCommand(cmd, arg) {
    if (!this.app) {
      throw new Error('Nenhuma transmissão ativa no momento.');
    }

    if (this.castType === 'exact') {
      switch (cmd) {
        case 'play':
          this.app.play(() => {});
          break;
        case 'pause':
          this.app.pause(() => {});
          break;
        case 'volup':
          this.currentMuted = false;
          this.currentVolume = Math.min(1, Number((this.currentVolume + 0.1).toFixed(2)));
          this.client?.setVolume({ level: this.currentVolume, muted: false }, () => {});
          break;
        case 'voldown':
          this.currentVolume = Math.max(0, Number((this.currentVolume - 0.1).toFixed(2)));
          this.client?.setVolume({ level: this.currentVolume }, () => {});
          break;
        case 'mute':
          this.currentMuted = !this.currentMuted;
          this.client?.setVolume({ muted: this.currentMuted }, () => {});
          break;
        case 'power':
          this.disconnect();
          break;
        default:
          break;
      }
      return { ok: true };
    }

    this.app.sendCmd(cmd, arg);
    return { ok: true };
  }

  disconnect(silent = false) {
    const oldClient = this.client;
    const oldApp = this.app;
    this.activeStreams.clear();
    this.app = null;
    this.client = null;
    this.device = null;
    this.castType = null;
    this.currentMeta = null;
    this.currentToken = '';
    this.finishedToken = '';
    this.tv90Synced = false;

    if (oldClient && oldApp) {
      try {
        oldClient.stop(oldApp, () => {});
      } catch {
        // ignore
      }
    }
    if (oldClient) {
      try {
        oldClient.close();
      } catch {
        // ignore
      }
    }
    if (!silent) {
      this.emitEvent({ status: 'idle' });
    }
  }

  shutdown() {
    this.disconnect();
    if (this.mediaServer) {
      try {
        this.mediaServer.close();
      } catch {
        // ignore
      }
      this.mediaServer = null;
      this.mediaPort = 0;
    }
  }
}

module.exports = {
  discoverCastDevices,
  CastSessionManager,
};
