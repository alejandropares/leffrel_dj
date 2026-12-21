import { useEffect, useState, useSyncExternalStore } from 'react';
import { Segmented } from '@/components/instruments/ParamKnob';
import { AudioEngine } from '@/engine/AudioEngine';
import { encodeAudioBuffer } from '@/engine/wav';
import { useAppStore } from '@/store/appStore';
import { useDawStore } from '@/store/dawStore';
import { useKeysStore } from '@/store/keysStore';
import { bounce, captureMode, ensureCaptureTrack, onCaptureChange, sendToDaw, sendToDeck, sendToSampler, startCapture, stopCapture, syncCaptureTrack, type BounceResult } from '@/studio/keys/KeysSession';
import { StudioEngine } from '@/studio/StudioEngine';

const GRIDS = [
  { value: 1, label: '1/4' },
  { value: 0.5, label: '1/8' },
  { value: 0.25, label: '1/16' },
  { value: 0.125, label: '1/32' },
];

function useCapture() {
  return useSyncExternalStore(
    (cb) => onCaptureChange(cb),
    () => captureMode(),
  );
}

function useTransport() {
  return useSyncExternalStore(
    (cb) => StudioEngine.onChange(cb),
    () => StudioEngine.playing,
  );
}

/** Capture (MIDI / audio into the DAW), bounce to WAV and one-click sends. */
export function KeysCapturePanel() {
  const mode = useCapture();
  const playing = useTransport();
  const capture = useKeysStore((s) => s.capture);
  const bounceSettings = useKeysStore((s) => s.bounce);
  const lastTake = useKeysStore((s) => s.lastTake);
  const captureTrackId = useKeysStore((s) => s.captureTrackId);
  const set = useKeysStore((s) => s.set);
  const tracks = useDawStore((s) => s.project.tracks);
  const selected = useDawStore((s) => s.selectedClipIds.length);
  const setWorkspace = useAppStore((s) => s.setWorkspace);
  const [result, setResult] = useState<BounceResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const target = tracks.find((t) => t.id === captureTrackId && t.instrument?.type === 'keys');

  useEffect(() => {
    if (!mode) return;
    const started = performance.now();
    const timer = setInterval(() => setElapsed((performance.now() - started) / 1000), 200);
    return () => clearInterval(timer);
  }, [mode]);

  const recButton = (m: 'midi' | 'audio', label: string, title: string) => (
    <button
      className={`flex items-center gap-1.5 rounded px-3 py-1.5 text-[11px] font-bold ring-1 ${mode === m ? 'animate-pulse bg-danger text-bg ring-danger' : 'text-danger ring-danger/50 hover:bg-danger/10'} disabled:opacity-30`}
      disabled={mode !== null && mode !== m}
      onClick={() => void (mode === m ? stopCapture() : startCapture(m))}
      title={title}
      data-testid={`keys-rec-${m}`}
    >
      <span className="h-2 w-2 rounded-full bg-current" />
      {mode === m ? `Stop ${elapsed.toFixed(1)}s` : label}
    </button>
  );

  const run = async () => {
    setBusy(true);
    try {
      setResult(await bounce());
    } finally {
      setBusy(false);
    }
  };

  const download = () => {
    if (!result) return;
    const url = URL.createObjectURL(new Blob([encodeAudioBuffer(result.buffer, 24)], { type: 'audio/wav' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${result.name}.wav`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  return (
    <div className="flex flex-wrap items-start gap-4" data-testid="keys-capture">
      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] font-bold text-text">Capture</span>
        <div className="flex items-center gap-2">
          {recButton('midi', 'Rec MIDI', 'Record notes (sustain pedal baked into note lengths) onto a DAW Keys track; starts the DAW transport if it is stopped')}
          {recButton('audio', 'Rec audio', 'Record the keys output after the FX into a new DAW audio clip, sample-accurate at the beat it starts')}
          <span className="text-[9px] text-muted">{playing ? 'DAW playing' : 'Starts the DAW'}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[10px] text-muted">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={capture.quantize} onChange={(e) => set({ capture: { ...capture, quantize: e.target.checked } })} className="accent-cyan" data-testid="keys-quantize" />
            Quantize
          </label>
          <select className="rounded bg-panel-2 px-1 py-0.5 text-[10px] text-text ring-1 ring-edge" value={capture.grid} disabled={!capture.quantize} onChange={(e) => set({ capture: { ...capture, grid: Number(e.target.value) } })}>
            {GRIDS.map((g) => (
              <option key={g.value} value={g.value}>
                {g.label}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1" title="Merge into the MIDI clip under the take instead of creating a new clip">
            <input type="checkbox" checked={capture.overdub} onChange={(e) => set({ capture: { ...capture, overdub: e.target.checked } })} className="accent-cyan" data-testid="keys-overdub" />
            Overdub
          </label>
        </div>
        <div className="flex items-center gap-2 text-[10px] text-muted">
          <span>→ {target ? <b className="text-text">{target.name}</b> : 'new Keys track on first take'}</span>
          <button
            className="rounded px-1.5 py-0.5 text-[10px] text-cyan ring-1 ring-cyan/40 hover:bg-cyan/10"
            title="Create (or update) the DAW Keys track with this patch and FX chain"
            onClick={() => {
              const id = ensureCaptureTrack();
              syncCaptureTrack(id);
              useDawStore.getState().set({ selectedTrackId: id });
              setWorkspace('daw');
            }}
          >
            {target ? 'Update DAW track' : 'New DAW Keys track'}
          </button>
          {target && (
            <button className="text-[10px] text-muted underline" onClick={() => set({ captureTrackId: null })} title="The next take goes to a new track">
              new track next
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] font-bold text-text">Bounce</span>
        <div className="flex items-center gap-2">
          <Segmented
            value={bounceSettings.source}
            options={[
              { value: 'take' as const, label: lastTake ? `Last take (${lastTake.lengthBeats / 4} bars)` : 'Last take', title: 'The most recent MIDI capture' },
              { value: 'selection' as const, label: `DAW selection${selected ? ` (${selected})` : ''}`, title: 'Selected MIDI clips on Keys tracks in the DAW' },
            ]}
            onChange={(source) => set({ bounce: { ...bounceSettings, source } })}
          />
          <label className="flex items-center gap-1 text-[10px] text-muted" title="Off: exactly the clip length (loops seamlessly). On: 4 s of release / reverb tail.">
            <input type="checkbox" checked={bounceSettings.tail} onChange={(e) => set({ bounce: { ...bounceSettings, tail: e.target.checked } })} className="accent-amber" />
            Tail
          </label>
          <button className="rounded bg-amber/20 px-3 py-1.5 text-[11px] font-bold text-amber ring-1 ring-amber/50 hover:bg-amber/30 disabled:opacity-40" disabled={busy} onClick={() => void run()} data-testid="keys-bounce">
            {busy ? 'Rendering…' : 'Bounce to WAV'}
          </button>
        </div>
        {result && (
          <div className="flex flex-wrap items-center gap-1.5 text-[10px]" data-testid="keys-bounce-result">
            <span className="max-w-[220px] truncate text-muted" title={result.file ? `audio/${result.file}` : 'Written to audio/ on the next save'}>
              ✓ {result.name} · {result.buffer.duration.toFixed(2)} s{result.file ? ' · in audio/' : ''}
            </span>
            <button className="rounded px-2 py-1 font-semibold text-cyan ring-1 ring-cyan/40 hover:bg-cyan/10" onClick={() => void sendToDaw(result)}>
              → DAW track
            </button>
            <div className="flex items-center overflow-hidden rounded ring-1 ring-amber/40">
              <button className="px-2 py-1 font-semibold text-amber hover:bg-amber/10" onClick={() => sendToSampler(result, bounceSettings.slot)}>
                → Sampler
              </button>
              <select className="bg-panel-2 px-1 py-1 text-amber" value={bounceSettings.slot} onChange={(e) => set({ bounce: { ...bounceSettings, slot: Number(e.target.value) } })}>
                {Array.from({ length: 16 }, (_, i) => (
                  <option key={i} value={i}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center overflow-hidden rounded ring-1 ring-magenta/40">
              <button className="px-2 py-1 font-semibold text-magenta hover:bg-magenta/10" onClick={() => void sendToDeck(result, bounceSettings.deck)}>
                → Deck
              </button>
              <select className="bg-panel-2 px-1 py-1 text-magenta" value={bounceSettings.deck} onChange={(e) => set({ bounce: { ...bounceSettings, deck: Number(e.target.value) } })}>
                {Array.from({ length: AudioEngine.get().decks.length || 4 }, (_, i) => (
                  <option key={i} value={i}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </div>
            <button className="rounded px-2 py-1 text-text ring-1 ring-edge hover:bg-panel-2" onClick={download}>
              Download
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
