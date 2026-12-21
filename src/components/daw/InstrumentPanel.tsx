import { useState } from 'react';
import { DrumKitEditor } from '@/components/instruments/DrumKitEditor';
import { SynthEditor } from '@/components/instruments/SynthEditor';
import { AudioEngine } from '@/engine/AudioEngine';
import { useDawStore } from '@/store/dawStore';
import { DrumSampler } from '@/studio/drums/DrumSampler';
import { PAD_BASE_NOTE } from '@/studio/drums/kit';
import { StudioEngine } from '@/studio/StudioEngine';
import { notify, useAppStore } from '@/store/appStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useKeysStore } from '@/store/keysStore';
import { syncCaptureTrack } from '@/studio/keys/KeysSession';

/** A Keys track: the patch is edited in the Keys studio; these buttons move it (and the FX chain) back and forth. */
function KeysTrackPanel({ trackId, patchName }: { trackId: string; patchName: string }) {
  const setWorkspace = useAppStore((s) => s.setWorkspace);
  const track = useDawStore((s) => s.project.tracks.find((t) => t.id === trackId));
  return (
    <div className="flex flex-wrap items-center gap-2 text-[11px]">
      <span className="text-muted">
        Patch <b className="text-text">{patchName}</b> · {track?.mixer.inserts.length ?? 0} FX on the channel strip
      </span>
      <button
        className="rounded bg-cyan/15 px-3 py-1.5 font-semibold text-cyan ring-1 ring-cyan/40 hover:bg-cyan/25"
        title="Open this track's patch and FX in the Keys studio; takes recorded there land on this track"
        onClick={() => {
          if (!track || track.instrument?.type !== 'keys') return;
          useKeysStore.getState().setPatch(track.instrument.patch);
          useKeysStore.getState().setChain(track.mixer.inserts.map((e) => ({ ...e, params: { ...e.params } })));
          useKeysStore.getState().set({ captureTrackId: trackId });
          useInstrumentsStore.getState().setTab('keys');
          setWorkspace('instruments');
        }}
      >
        Edit in Keys studio
      </button>
      <button
        className="rounded px-3 py-1.5 text-text ring-1 ring-edge hover:bg-panel-2"
        title="Replace this track's patch and FX with the Keys studio's current sound"
        onClick={() => {
          syncCaptureTrack(trackId);
          notify('success', 'Track updated from the Keys studio');
        }}
      >
        Take sound from Keys studio
      </button>
    </div>
  );
}

/** The instrument of a DAW track (same editors as the Instruments workspace). */
export function InstrumentPanel({ trackId }: { trackId: string }) {
  const track = useDawStore((s) => s.project.tracks.find((t) => t.id === trackId));
  const setInstrument = useDawStore((s) => s.setInstrument);
  const close = () => useDawStore.getState().set({ instrumentTrackId: null });
  const [pad, setPad] = useState(0);
  if (!track?.instrument) return null;
  const config = track.instrument;
  const instrument = StudioEngine.getGraph()?.instrument(trackId) ?? null;
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-edge px-3 py-1.5">
        <span className="h-3 w-3 rounded-sm" style={{ background: track.color }} />
        <span className="text-[12px] font-semibold text-text">{track.name}</span>
        <span className="text-[10px] text-muted">{config.type === 'synth' ? 'PolySynth' : config.type === 'keys' ? 'Piano & Keys' : 'Drum sampler'} · play it from the keyboard while the track is selected or armed</span>
        <button className="ml-auto rounded px-2 py-0.5 text-[11px] text-muted hover:text-text" onClick={close}>
          ✕
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {config.type === 'keys' ? (
          <KeysTrackPanel trackId={trackId} patchName={config.patch.name} />
        ) : config.type === 'synth' ? (
          <SynthEditor params={config.params} onChange={(params, key) => setInstrument(trackId, { type: 'synth', params }, key && `${trackId}:${key}`)} />
        ) : (
          <DrumKitEditor
            kit={config.kit}
            onChange={(kit, key) => setInstrument(trackId, { type: 'drums', kit }, key && `${trackId}:${key}`)}
            sampler={instrument instanceof DrumSampler ? instrument : null}
            selected={pad}
            onSelect={setPad}
            onTrigger={(p, velocity) => {
              void AudioEngine.get().resume();
              instrument?.noteOn(PAD_BASE_NOTE + p, velocity);
            }}
          />
        )}
      </div>
    </div>
  );
}
