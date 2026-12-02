import { Capacitor, CapacitorHttp } from '@capacitor/core';
import localCreditsData from '../data/creditos.json';
import localVideosListaRaw from '../data/videos_lista.js?raw';
import { buildCatalogFromGlobals, parseVideosListaScript } from './catalogParser';
import type { CreditsPayload, MuralPost, Tv90Catalog, YoutubeOEmbedInfo } from './types';

export const TV90_ORIGIN = 'https://tv90.com.br';

interface RawCreditsJson {
  t?: number;
  canais?: Array<[string, string, number]>;
}

function parseCreditsPayload(parsed: RawCreditsJson): CreditsPayload {
  const channels = (parsed.canais ?? []).map(([channelId, name, videoCount]) => ({
    channelId,
    name,
    videoCount,
    url: `https://www.youtube.com/channel/${channelId}`,
  }));
  return {
    updatedAt: parsed.t ?? 0,
    channels,
  };
}

export function getLocalCatalog(): Tv90Catalog {
  return parseVideosListaScript(localVideosListaRaw);
}

export function getLocalCredits(): CreditsPayload {
  return parseCreditsPayload(localCreditsData as RawCreditsJson);
}

function resolvePath(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (typeof window !== 'undefined' && window.tv90Desktop?.isElectron) {
    return `${TV90_ORIGIN}${normalized}`;
  }
  if (typeof window !== 'undefined' && Capacitor.isNativePlatform()) {
    return `${TV90_ORIGIN}${normalized}`;
  }
  if (typeof window !== 'undefined' && import.meta.env.DEV) {
    return `/tv90-api${normalized}`;
  }
  return `${TV90_ORIGIN}${normalized}`;
}

async function fetchTextTransport(path: string): Promise<string> {
  if (typeof window !== 'undefined' && window.tv90Desktop?.isElectron) {
    const res = await window.tv90Desktop.fetchText(`${TV90_ORIGIN}${path}`);
    if (!res.ok) throw new Error(`HTTP ${res.status} em ${path}`);
    return res.text;
  }

  if (typeof window !== 'undefined' && Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.get({
      url: `${TV90_ORIGIN}${path}`,
      responseType: 'text',
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status} em ${path}`);
    }
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
  }

  const res = await fetch(resolvePath(path), { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} em ${path}`);
  return res.text();
}

function loadScriptCatalogBrowser(): Promise<Tv90Catalog> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-tv90-lista="1"]');
    if (existing) existing.remove();

    const script = document.createElement('script');
    script.src = `${TV90_ORIGIN}/videos-lista.php?z=${Date.now()}`;
    script.async = true;
    script.dataset.tv90Lista = '1';
    script.onload = () => {
      try {
        resolve(
          buildCatalogFromGlobals({
            TV90_LISTA: window.TV90_LISTA,
            TV90_C90: window.TV90_C90,
            TV90_AR: window.TV90_AR,
            TV90_CURTOS: window.TV90_CURTOS,
            TV90_REMOVIDOS: window.TV90_REMOVIDOS,
          }),
        );
      } catch (err) {
        reject(err);
      }
    };
    script.onerror = () => reject(new Error('Falha ao carregar /videos-lista.php'));
    document.head.appendChild(script);
  });
}

export async function fetchCatalog(options?: { tryRemote?: boolean }): Promise<Tv90Catalog> {
  if (!options?.tryRemote) {
    return getLocalCatalog();
  }

  if (
    typeof window !== 'undefined' &&
    !window.tv90Desktop?.isElectron &&
    !Capacitor.isNativePlatform() &&
    !import.meta.env.DEV
  ) {
    try {
      return await loadScriptCatalogBrowser();
    } catch {
      return getLocalCatalog();
    }
  }

  try {
    const text = await fetchTextTransport(`/videos-lista.php?z=${Date.now()}`);
    return parseVideosListaScript(text);
  } catch {
    if (typeof document !== 'undefined') {
      try {
        return await loadScriptCatalogBrowser();
      } catch {
        return getLocalCatalog();
      }
    }
    return getLocalCatalog();
  }
}

export async function fetchCredits(options?: { tryRemote?: boolean }): Promise<CreditsPayload> {
  if (!options?.tryRemote) {
    return getLocalCredits();
  }

  try {
    const raw = await fetchTextTransport(`/creditos.php?z=${Date.now()}`);
    const parsed = JSON.parse(raw) as RawCreditsJson;
    if (!Array.isArray(parsed.canais) || parsed.canais.length === 0) {
      return getLocalCredits();
    }
    return parseCreditsPayload(parsed);
  } catch {
    return getLocalCredits();
  }
}

export async function fetchRemoteVersion(): Promise<number> {
  const raw = await fetchTextTransport(`/cast/versao.json?z=${Date.now()}`);
  const parsed = JSON.parse(raw) as { v?: number };
  return Number(parsed.v ?? 0);
}

export async function fetchMural(): Promise<MuralPost[]> {
  const raw = await fetchTextTransport(`/mural.php?t=${Date.now()}`);
  const parsed = JSON.parse(raw) as { ok?: boolean; recados?: MuralPost[] };
  if (!parsed.ok) return [];
  return parsed.recados ?? [];
}

export async function fetchYoutubeOEmbed(videoId: string): Promise<YoutubeOEmbedInfo | null> {
  try {
    const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`,
    )}&format=json`;
    const res = await fetch(url);
    if (!res.ok) return null;
    return (await res.json()) as YoutubeOEmbedInfo;
  } catch {
    return null;
  }
}

export async function sendBipeSuggestion(payload: {
  motivo: 'mensagem' | 'conteudo' | 'bug';
  nome: string;
  email: string;
  mensagem: string;
  campos: Record<string, unknown>;
}): Promise<{ ok: boolean; erro?: string }> {
  const body = { ...payload, site: '' };
  if (typeof window !== 'undefined' && window.tv90Desktop?.isElectron) {
    const res = await window.tv90Desktop.postJson(`${TV90_ORIGIN}/alo.php`, body, 'application/json');
    return JSON.parse(res.text) as { ok: boolean; erro?: string };
  }
  const res = await fetch(resolvePath('/alo.php'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await res.json()) as { ok: boolean; erro?: string };
}
