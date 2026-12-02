import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Heart, Search, X } from 'lucide-react';
import { fetchCredits } from '../core/apiClient';
import type { CreditChannel } from '../core/types';

interface CreditsModalProps {
  open: boolean;
  onClose: () => void;
  onOpenExternal: (url: string) => void;
}

export function CreditsModal({ open, onClose, onOpenExternal }: CreditsModalProps) {
  const [channels, setChannels] = useState<CreditChannel[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!open || channels.length > 0) return;
    setLoading(true);
    setError('');
    fetchCredits()
      .then((res) => setChannels(res.channels))
      .catch((err) => setError(err instanceof Error ? err.message : 'Erro ao carregar créditos.'))
      .finally(() => setLoading(false));
  }, [open, channels.length]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter((c) => c.name.toLowerCase().includes(q));
  }, [channels, query]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Créditos da TV 90">
      <div className="modal-card credits-card">
        <div className="modal-header">
          <div>
            <h2>Créditos Oficiais &amp; Acervo</h2>
            <p className="modal-sub">
              Projeto original de <strong>Danilo Nogy (Canal 90)</strong>, inspirado no{' '}
              <strong>My90sTV</strong> de Joey Cato.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar">
            <X size={18} />
          </button>
        </div>

        <div className="credits-highlights">
          <button
            type="button"
            className="credit-pill"
            onClick={() => onOpenExternal('https://tv90.com.br/')}
          >
            <ExternalLink size={14} /> Site oficial tv90.com.br
          </button>
          <button
            type="button"
            className="credit-pill"
            onClick={() => onOpenExternal('https://www.youtube.com/@canal90')}
          >
            <ExternalLink size={14} /> Criador: Canal 90
          </button>
          <button
            type="button"
            className="credit-pill"
            onClick={() => onOpenExternal('https://90s.myretrotvs.com/')}
          >
            <ExternalLink size={14} /> Inspiração: My90sTV
          </button>
          <button
            type="button"
            className="credit-pill accent"
            onClick={() => onOpenExternal('https://tv90.com.br/')}
          >
            <Heart size={14} /> Apoiar o projeto original
          </button>
        </div>

        <div className="search-box">
          <Search size={16} />
          <input
            type="text"
            placeholder={`Buscar entre ${channels.length || '...'} acervos e colaboradores...`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div className="credits-list">
          {loading && <p className="muted">Carregando créditos do acervo...</p>}
          {error && <p className="error-text">{error}</p>}
          {!loading &&
            !error &&
            filtered.map((ch) => (
              <button
                key={ch.channelId}
                type="button"
                className="credit-row"
                onClick={() => onOpenExternal(ch.url)}
              >
                <span className="credit-name">{ch.name}</span>
                <span className="credit-count">
                  {ch.videoCount} {ch.videoCount === 1 ? 'vídeo' : 'vídeos'}
                </span>
              </button>
            ))}
        </div>
      </div>
    </div>
  );
}
