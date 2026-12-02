import { describe, expect, it } from 'vitest';
import { getLocalCatalog, getLocalCredits } from '../src/core/apiClient';
import {
  EGG_CHANNEL_NUMBER,
  expandAspectRatios,
  extractWindowJson,
  parseVideosListaScript,
} from '../src/core/catalogParser';
import {
  cleanSongTitle,
  computeRandomStartTime,
  currentPeriodCode,
  isVideoEligible,
  pickNextVideo,
  pickPoolVideo,
} from '../src/core/scheduleEngine';

const SAMPLE_SCRIPT = `
window.TV90_LISTA={"v":1795815787,"canais":{"CULTURA":[["IW0ka6e66UU","TODOS",["MANHA","TARDE"],1],["sUUZ_1xw3TM","SEMANA",["NOITE"],0],["removed1234","TODOS",["MANHA"],1]],"MTV":[["nWK0kqjPSVI","TODOS",["MANHA","TARDE","NOITE"],0,1]]}};
window.TV90_C90=["c90video123","removed1234"];
window.TV90_AR={"1.333":"IW0ka6e66UUsUUZ_1xw3TM","1.778":"nWK0kqjPSVI"};
window.TV90_CURTOS={"IW0ka6e66UU":90,"sUUZ_1xw3TM":400};
window.TV90_REMOVIDOS=["removed1234"];
`;

describe('catalogParser', () => {
  it('extrai objetos globais sem eval e filtra TV90_REMOVIDOS', () => {
    const catalog = parseVideosListaScript(SAMPLE_SCRIPT);
    expect(catalog.version).toBe(1795815787);

    const cultura = catalog.channels.find((c) => c.name === 'CULTURA');
    expect(cultura?.number).toBe(2);
    expect(cultura?.videos.map((v) => v.id)).toEqual(['IW0ka6e66UU', 'sUUZ_1xw3TM']);

    const mtv = catalog.channels.find((c) => c.name === 'MTV');
    expect(mtv?.videos[0]?.musica).toBe(true);

    const c90 = catalog.channels.find((c) => c.number === 90);
    expect(c90?.hidden).toBe(true);
    expect(c90?.videos.map((v) => v.id)).toEqual(['c90video123']);

    const egg = catalog.channels.find((c) => c.number === EGG_CHANNEL_NUMBER);
    expect(egg?.egg).toBe(true);
  });

  it('expande aspect ratios empacotados de 11 em 11 caracteres', () => {
    const ar = expandAspectRatios({ '1.333': 'IW0ka6e66UUsUUZ_1xw3TM' });
    expect(ar.get('IW0ka6e66UU')).toBeCloseTo(1.333, 3);
    expect(ar.get('sUUZ_1xw3TM')).toBeCloseTo(1.333, 3);
  });

  it('retorna null quando variável não existe no script', () => {
    expect(extractWindowJson('window.OUTRA={};', 'TV90_LISTA')).toBeNull();
  });
});

describe('scheduleEngine', () => {
  const catalog = parseVideosListaScript(SAMPLE_SCRIPT);
  const cultura = catalog.channels.find((c) => c.name === 'CULTURA')!;

  it('respeita períodos e regras de dia no modo AOVIVO', () => {
    const segManha = new Date(2026, 10, 23, 9, 0, 0); // segunda 09:00
    const domNoite = new Date(2026, 10, 22, 21, 0, 0); // domingo 21:00

    expect(currentPeriodCode(segManha)).toBe('MANHA');
    expect(currentPeriodCode(domNoite)).toBe('NOITE');

    expect(isVideoEligible(cultura.videos[0], 'AOVIVO', segManha)).toBe(true);
    expect(isVideoEligible(cultura.videos[1], 'AOVIVO', segManha)).toBe(false);
    expect(isVideoEligible(cultura.videos[1], 'AOVIVO', domNoite)).toBe(false); // SEMANA exclui DOM
  });

  it('seleciona vídeo elegível e pool KIDS/MUSICA corretamente', () => {
    const next = pickNextVideo(cultura, 'KIDS', [], new Set());
    expect(next?.id).toBe('IW0ka6e66UU');

    const poolMusica = pickPoolVideo(catalog.channels, 'MUSICA', [], new Set());
    expect(poolMusica?.video.id).toBe('nWK0kqjPSVI');
  });

  it('calcula tempo inicial aleatório respeitando curtos e modo MUSICA', () => {
    expect(computeRandomStartTime('nWK0kqjPSVI', 'MUSICA', catalog.shortDurations)).toBe(1);
    expect(computeRandomStartTime('IW0ka6e66UU', 'PADRAO', catalog.shortDurations)).toBe(0);
    const tLong = computeRandomStartTime('sUUZ_1xw3TM', 'PADRAO', catalog.shortDurations);
    expect(tLong).toBeGreaterThanOrEqual(5);
    expect(tLong).toBeLessThanOrEqual(120);
  });

  it('limpa sufixos de clipes no modo MUSICA', () => {
    expect(cleanSongTitle('Legião Urbana - Tempo Perdido (Official Music Video) [HD]')).toBe(
      'Legião Urbana - Tempo Perdido',
    );
  });
});

describe('offline catalog & credits', () => {
  it('carrega catálogo embutido localmente sem depender de tv90.com.br', () => {
    const catalog = getLocalCatalog();
    expect(catalog.version).toBeGreaterThan(0);
    const totalVideos = catalog.channels.reduce((sum, ch) => sum + ch.videos.length, 0);
    expect(totalVideos).toBeGreaterThan(2000);
    expect(catalog.channels.some((c) => c.name === 'CULTURA')).toBe(true);
    expect(catalog.channels.some((c) => c.number === 90)).toBe(true);
    expect(catalog.channels.some((c) => c.number === EGG_CHANNEL_NUMBER)).toBe(true);
  });

  it('carrega créditos embutidos localmente sem depender de tv90.com.br', () => {
    const credits = getLocalCredits();
    expect(credits.channels.length).toBe(360);
    expect(credits.channels[0]?.url).toMatch(/^https:\/\/www\.youtube\.com\/channel\//);
  });
});
