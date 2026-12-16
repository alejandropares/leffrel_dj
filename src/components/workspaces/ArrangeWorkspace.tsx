import { useEffect, useState } from 'react';
import { InstrumentPanel } from '@/components/daw/InstrumentPanel';
import { MixerView } from '@/components/daw/MixerView';
import { PianoRoll } from '@/components/daw/PianoRoll';
import { Timeline } from '@/components/daw/Timeline';
import { TransportBar } from '@/components/daw/TransportBar';
import { useDawStore } from '@/store/dawStore';
import { StudioEngine } from '@/studio/StudioEngine';

const isTyping = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return Boolean(el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.closest('[data-pianoroll]')));
};

/**
 * Module 1: multi-track DAW — arrangement timeline with audio and MIDI
 * clips, piano roll, instrument editors, mixer with EQ / compressor /
 * sends, reverb and delay returns, loop, metronome, MIDI recording, undo,
 * mixdown export and track bounce.
 */
export function ArrangeWorkspace() {
  const view = useDawStore((s) => s.view);
  const editing = useDawStore((s) => s.editing);
  const instrumentTrackId = useDawStore((s) => s.instrumentTrackId);
  const [keys, setKeys] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    void StudioEngine.init().then(() => setReady(true));
  }, []);

  // Notes from USB MIDI always reach the selected / armed track; the computer keyboard only when ⌨ Keys is on.
  useEffect(() => StudioEngine.enableMonitoring(keys), [keys]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const s = useDawStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (e.code === 'Space') {
        e.preventDefault();
        StudioEngine.toggle();
      } else if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
      } else if (mod && key === 'y') {
        e.preventDefault();
        s.redo();
      } else if (mod && key === 'd') {
        e.preventDefault();
        s.duplicateClips(s.selectedClipIds);
      } else if (mod && key === 'e') {
        e.preventDefault();
        s.splitClipsAt(s.selectedClipIds, StudioEngine.position());
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedClipIds.length) {
        e.preventDefault();
        s.deleteClips(s.selectedClipIds);
      } else if (e.key === 'Home') {
        e.preventDefault();
        StudioEngine.seek(0);
      } else if (e.shiftKey && key === 'r') {
        e.preventDefault();
        if (StudioEngine.recording) StudioEngine.stop();
        else void StudioEngine.record();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const bottom = editing ? 'roll' : instrumentTrackId ? 'instrument' : null;

  return (
    <div className="flex h-full flex-col gap-2 p-3">
      <TransportBar keysEnabled={keys} onKeys={setKeys} />
      {!ready ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted">Starting the studio engine…</div>
      ) : view === 'mixer' ? (
        <MixerView />
      ) : (
        <>
          <Timeline />
          {bottom && (
            <div className="h-[44%] min-h-[240px] shrink-0 overflow-hidden rounded-xl bg-panel ring-1 ring-edge">
              {bottom === 'roll' && editing ? <PianoRoll key={editing.clipId} trackId={editing.trackId} clipId={editing.clipId} /> : <InstrumentPanel trackId={instrumentTrackId!} />}
            </div>
          )}
        </>
      )}
    </div>
  );
}
