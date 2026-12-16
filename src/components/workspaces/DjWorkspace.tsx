import { ControllerSwitcher } from '@/components/dj/ControllerSwitcher';
import { DdjFlx10View, DdjFlx4View } from '@/components/dj/ControllerLayouts';
import { WaveformStack } from '@/components/dj/DeckWaveforms';
import { LibraryPanel } from '@/components/dj/LibraryPanel';
import { OutputSelect } from '@/components/dj/MasterSections';
import { useViewPrefs } from '@/components/dj/waveform/prefs';
import { useDjStore } from '@/store/djStore';

/** Module 2: DJ decks — waveforms on top, the controller below, library on the right. */
export function DjWorkspace() {
  const controller = useDjStore((s) => s.controller);
  const libraryOpen = useViewPrefs((s) => s.libraryOpen);
  const setPrefs = useViewPrefs((s) => s.set);
  const flx10 = controller === 'DDJ-FLX10';
  return (
    <div className="flex h-full gap-3 p-3">
      <div data-scroll-root className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden pr-1">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <ControllerSwitcher />
          <div className="flex items-center gap-2">
            <OutputSelect />
            {!libraryOpen && (
              <button className="rounded px-2 py-1 text-[10px] text-muted ring-1 ring-edge hover:text-text" onClick={() => setPrefs({ libraryOpen: true })}>
                ‹ Library
              </button>
            )}
          </div>
        </div>
        {/* Waveforms stay pinned while a tall controller scrolls underneath. */}
        <div className="sticky top-0 z-10 -mt-3 bg-bg pt-3">
          <WaveformStack decks={flx10 ? [0, 1, 2, 3] : [0, 1]} />
        </div>
        {flx10 ? <DdjFlx10View /> : <DdjFlx4View />}
      </div>
      {libraryOpen && (
        <div className="w-72 shrink-0">
          <LibraryPanel onClose={() => setPrefs({ libraryOpen: false })} />
        </div>
      )}
    </div>
  );
}
