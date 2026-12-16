import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { AudioEngine } from '@/engine/AudioEngine';
import { camelot } from '@/engine/analysis/keyDetection';
import { addToLibrary, pickAudio } from '@/services/audioImport';
import { loadItemToDeck } from '@/store/controlRouter';
import { useDjStore } from '@/store/djStore';
import { useLibraryStore, type LibraryItem } from '@/store/libraryStore';
import { formatTime } from '@/lib/useAnimationFrame';
import { DECK_COLORS } from './DeckWaveforms';
import { LIBRARY_MIME } from './waveform/prefs';

/** First deck that is empty, else first that is not playing, else null. */
function freeDeck(decks: number[]): number | null {
  const engine = AudioEngine.get();
  if (!engine.ready) return decks[0] ?? null;
  return decks.find((d) => !engine.deck(d).snapshot.loaded) ?? decks.find((d) => !engine.deck(d).snapshot.playing) ?? null;
}

/**
 * Track library: search, BPM and key (Camelot) at a glance, LOAD buttons per
 * deck, drag a row onto a deck or waveform, double-click to load into a free
 * deck. The hardware BROWSE / LOAD drive the same selection.
 */
export function LibraryPanel({ onClose }: { onClose?: () => void }) {
  const items = useLibraryStore((s) => s.items);
  const selectedIndex = useLibraryStore((s) => s.selectedIndex);
  const select = useLibraryStore((s) => s.select);
  const controller = useDjStore((s) => s.controller);
  const loadedIds = useDjStore(useShallow((s) => s.decks.map((d) => (d.loaded ? d.trackId : null))));
  const decks = controller === 'DDJ-FLX10' ? [0, 1, 2, 3] : [0, 1];
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const q = query.trim().toLowerCase();
  const visible = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !q || `${item.title} ${item.artist ?? ''}`.toLowerCase().includes(q));

  // Keep the BROWSE selection in view.
  useEffect(() => {
    listRef.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  const row = ({ item, index }: { item: LibraryItem; index: number }) => {
    const bpm = item.analysis?.beatGrid.bpm;
    const key = item.analysis?.key ?? null;
    const onDecks = decks.filter((d) => loadedIds[d] === item.id);
    return (
      <div
        key={item.id}
        data-selected={index === selectedIndex}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(LIBRARY_MIME, item.id);
          e.dataTransfer.effectAllowed = 'copy';
        }}
        className={`grid cursor-grab grid-cols-[1fr_auto] items-center gap-x-2 border-b border-edge/50 px-3 py-1.5 text-[11px] active:cursor-grabbing ${index === selectedIndex ? 'bg-cyan/10' : 'hover:bg-panel-2'}`}
        onClick={() => select(index)}
        onDoubleClick={() => {
          const d = freeDeck(decks);
          if (d !== null) void loadItemToDeck(d, item);
        }}
        title="Drag onto a deck or waveform · double-click to load into a free deck"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            {item.kind === 'stems' && <span className="rounded bg-magenta/20 px-1 text-[8px] font-bold text-magenta">{item.stems.length} STEMS</span>}
            <span className="truncate text-text">{item.title}</span>
            {onDecks.map((d) => (
              <span key={d} className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: DECK_COLORS[d] }} title={`On deck ${d + 1}`} />
            ))}
          </div>
          <div className="flex gap-2 truncate font-mono text-[10px] text-muted">
            <span className="truncate font-sans">{item.artist ?? '—'}</span>
            <span>{formatTime(item.stems[0]?.buffer.duration ?? 0).slice(0, -2)}</span>
            <span className="text-text">{bpm ? bpm.toFixed(1) : '…'}</span>
            <span className="text-magenta">{key ? camelot(key) : ''}</span>
          </div>
        </div>
        <div className="flex gap-0.5">
          {decks.map((d) => (
            <button
              key={d}
              className="rounded px-1.5 py-0.5 font-mono text-[9px] font-bold text-bg"
              style={{ background: DECK_COLORS[d] }}
              title={`Load to deck ${d + 1}`}
              onClick={(e) => {
                e.stopPropagation();
                void loadItemToDeck(d, item);
              }}
            >
              {d + 1}
            </button>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col rounded-xl bg-panel ring-1 ring-edge">
      <div className="flex items-center gap-2 border-b border-edge px-3 py-2">
        <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Library</span>
        <span className="text-[10px] text-muted">{items.length}</span>
        <div className="flex-1" />
        <button
          className="rounded bg-cyan/15 px-2 py-1 text-[10px] font-semibold text-cyan ring-1 ring-cyan/40 hover:bg-cyan/25"
          onClick={async () => (await pickAudio(true)).forEach(addToLibrary)}
        >
          + Import
        </button>
        {onClose && (
          <button className="px-1 text-muted hover:text-text" onClick={onClose} title="Hide library">
            ›
          </button>
        )}
      </div>
      <div className="border-b border-edge px-3 py-1.5">
        <input
          className="w-full rounded bg-panel-2 px-2 py-1 text-[11px] text-text ring-1 ring-edge placeholder:text-muted"
          placeholder="Search title or artist…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
        {items.length === 0 && (
          <p className="p-3 text-[11px] leading-relaxed text-muted">
            Import tracks or drop audio files anywhere. Stems from the Decomposer show up here too. Drag a track onto a deck to load it.
          </p>
        )}
        {items.length > 0 && visible.length === 0 && <p className="p-3 text-[11px] text-muted">No match for “{query}”.</p>}
        {visible.map(row)}
      </div>
    </div>
  );
}
