import { addToLibrary, pickAudio } from '@/services/audioImport';
import { loadItemToDeck } from '@/store/controlRouter';
import { useDjStore } from '@/store/djStore';
import { useLibraryStore } from '@/store/libraryStore';
import { formatTime } from '@/lib/useAnimationFrame';
import { DECK_COLORS } from './DeckWaveforms';

/** Shared asset library browser with per-deck LOAD buttons (the hardware BROWSE / LOAD also drive it). */
export function LibraryPanel() {
  const items = useLibraryStore((s) => s.items);
  const selectedIndex = useLibraryStore((s) => s.selectedIndex);
  const select = useLibraryStore((s) => s.select);
  const controller = useDjStore((s) => s.controller);
  const decks = controller === 'DDJ-FLX10' ? [0, 1, 2, 3] : [0, 1];

  return (
    <div className="flex h-full flex-col rounded-xl bg-panel ring-1 ring-edge">
      <div className="flex items-center justify-between border-b border-edge px-3 py-2">
        <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Library</span>
        <button
          className="rounded bg-cyan/15 px-2 py-1 text-[10px] font-semibold text-cyan ring-1 ring-cyan/40 hover:bg-cyan/25"
          onClick={async () => (await pickAudio(true)).forEach(addToLibrary)}
        >
          + Import
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {items.length === 0 && (
          <p className="p-3 text-[11px] leading-relaxed text-muted">
            Import tracks or drop audio files anywhere. Stems from the Decomposer show up here too.
          </p>
        )}
        {items.map((item, i) => (
          <div
            key={item.id}
            className={`flex items-center gap-2 border-b border-edge/50 px-3 py-1.5 text-[11px] ${i === selectedIndex ? 'bg-cyan/10' : 'hover:bg-panel-2'}`}
            onClick={() => select(i)}
          >
            <span className={`rounded px-1 text-[8px] font-bold ${item.kind === 'stems' ? 'bg-magenta/20 text-magenta' : 'bg-edge text-muted'}`}>
              {item.kind === 'stems' ? `${item.stems.length} STEMS` : 'TRACK'}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-text">{item.title}</div>
              <div className="truncate text-[10px] text-muted">
                {item.artist ?? '—'} · {formatTime(item.stems[0]?.buffer.duration ?? 0)}
                {item.analysis ? ` · ${item.analysis.beatGrid.bpm.toFixed(1)} BPM` : ''}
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
        ))}
      </div>
    </div>
  );
}
