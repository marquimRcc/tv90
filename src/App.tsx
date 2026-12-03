import { useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Layers, Tv } from 'lucide-react';
import { KidsSyncView } from './components/KidsSyncView';
import { NativePlayerApp } from './components/NativePlayerApp';
import { WrapperShell } from './components/WrapperShell';

type StrategyMode = 'A' | 'B';

export function App() {
  const [strategy, setStrategy] = useState<StrategyMode>('A');

  const isKidsSyncView =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('view') === 'kids-sync';

  if (isKidsSyncView) {
    return <KidsSyncView open standalone />;
  }

  const platformLabel = window.tv90Desktop?.isElectron
    ? `Desktop (${window.tv90Desktop.platform})`
    : Capacitor.isNativePlatform()
      ? `Mobile (${Capacitor.getPlatform()})`
      : 'Web / PWA';

  const openExternal = (url: string) => {
    if (window.tv90Desktop?.isElectron) {
      window.tv90Desktop.openExternal(url).catch(() => {});
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="app-root">
      <header className="top-bar">
        <div className="brand">
          <Tv size={18} className="brand-icon" />
          <span className="brand-title vcr-font">TV 90</span>
          <span className="platform-pill">{platformLabel}</span>
          <span className="credit-note">
            Acervo &amp; projeto original:{' '}
            <button type="button" className="link-inline" onClick={() => openExternal('https://tv90.com.br/')}>
              tv90.com.br
            </button>{' '}
            • Canal 90
          </span>
        </div>

        <div className="strategy-switch" role="tablist" aria-label="Estratégia técnica">
          <button
            type="button"
            role="tab"
            aria-selected={strategy === 'A'}
            className={`switch-btn ${strategy === 'A' ? 'active' : ''}`}
            onClick={() => setStrategy('A')}
          >
            <Layers size={14} /> Estratégia A · Nativo APIs
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={strategy === 'B'}
            className={`switch-btn ${strategy === 'B' ? 'active' : ''}`}
            onClick={() => setStrategy('B')}
          >
            <Tv size={14} /> Estratégia B · Wrapper Oficial
          </button>
        </div>
      </header>

      <main className="main-area">
        {strategy === 'A' ? (
          <NativePlayerApp onOpenExternal={openExternal} />
        ) : (
          <WrapperShell onOpenExternal={openExternal} />
        )}
      </main>
    </div>
  );
}

export default App;
