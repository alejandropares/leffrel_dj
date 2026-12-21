import { useEffect, useState, useSyncExternalStore } from 'react';
import { LevelMeter } from '@/components/controls/LevelMeter';
import { DrumKitEditor } from '@/components/instruments/DrumKitEditor';
import { Segmented } from '@/components/instruments/ParamKnob';
import { PianoKeyboard } from '@/components/instruments/PianoKeyboard';
import { StepSequencer } from '@/components/instruments/StepSequencer';
import { SynthEditor } from '@/components/instruments/SynthEditor';
import { AudioEngine } from '@/engine/AudioEngine';
import { encodeAudioBuffer } from '@/engine/wav';
import { notify, useAppStore } from '@/store/appStore';
import { useDawStore } from '@/store/dawStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useKeysStore } from '@/store/keysStore';
import { newId, useLibraryStore } from '@/store/libraryStore';
import { PAD_BASE_NOTE, PAD_COUNT } from '@/studio/drums/kit';
import { noteInput } from '@/studio/NoteInput';
import { Rack } from '@/studio/Rack';
import { KeysStudio } from '@/components/keys/KeysStudio';
import { KeysRack } from '@/studio/keys/KeysRack';

const useRack = () => useSyncExternalStore((cb) => Rack.onChange(cb), () => `${Boolean(Rack.synth)}|${Rack.playing}`);

/** MIDI note → pad: GM-style 36–51, otherwise the keyboard row from A = pad 1. */
const pitchToPad = (pitch: number) => (pitch >= PAD_BASE_NOTE && pitch < PAD_BASE_NOTE + PAD_COUNT ? pitch - PAD_BASE_NOTE : (((pitch - 12 * (noteInput.octave + 1)) % 16) + 16) % 16);

function SequencerBar() {
  useRack();
  const pattern = useInstrumentsStore((s) => s.pattern);
  const setPattern = useInstrumentsStore((s) => s.setPattern);
  const setSteps = useInstrumentsStore((s) => s.setSteps);
  const clearPattern = useInstrumentsStore((s) => s.clearPattern);
  const bpm = useDawStore((s) => s.project.bpm);
  const update = useDawStore((s) => s.update);
  const [slot, setSlot] = useState(0);
  const setWorkspace = useAppStore((s) => s.setWorkspace);

  const bounce = async (target: 'sampler' | 'library') => {
    const buffer = await Rack.bounceDrums(pattern.steps === 32 ? 2 : 1);
    if (target === 'sampler') {
      AudioEngine.get().sampler.load(slot, { name: `Beat ${bpm} BPM`, buffer });
      notify('success', `Bounced the beat to DJ sampler slot ${slot + 1}`);
    } else {
      useLibraryStore.getState().add({ id: newId('bounce'), kind: 'track', title: `Beat ${Math.round(bpm)} BPM`, artist: 'Leffrel Drum Machine', stems: [{ name: 'mix', buffer }] });
      notify('success', 'Added the bounced beat to the DJ library');
    }
  };

  const download = async () => {
    const buffer = await Rack.bounceDrums(pattern.steps === 32 ? 2 : 1);
    const url = URL.createObjectURL(new Blob([encodeAudioBuffer(buffer, 24)], { type: 'audio/wav' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `Beat ${Math.round(bpm)} BPM.wav`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        className={`h-9 w-9 rounded-full text-sm font-bold ${Rack.playing ? 'bg-amber text-bg shadow-[0_0_12px_var(--color-amber)]' : 'bg-lime/90 text-bg'}`}
        onClick={() => (Rack.playing ? Rack.stop() : Rack.start())}
        title="Play / stop the pattern"
      >
        {Rack.playing ? '■' : '▶'}
      </button>
      <label className="flex items-center gap-1.5 text-[10px] text-muted" title="Shared with the DAW project">
        BPM
        <input
          type="number"
          min={40}
          max={240}
          step={0.5}
          value={bpm}
          onChange={(e) => update((p) => ({ ...p, bpm: Math.max(40, Math.min(240, Number(e.target.value) || p.bpm)) }), 'bpm')}
          className="w-16 rounded bg-panel-2 px-1.5 py-1 font-mono text-[11px] text-text ring-1 ring-edge"
        />
      </label>
      <label className="flex items-center gap-1.5 text-[10px] text-muted">
        Swing
        <input type="range" min={0} max={0.6} step={0.01} value={pattern.swing} onChange={(e) => setPattern({ ...pattern, swing: Number(e.target.value) })} className="w-24 accent-amber" />
        <span className="w-8 font-mono text-text">{Math.round(pattern.swing * 100)}%</span>
      </label>
      <Segmented
        value={pattern.steps}
        options={[
          { value: 16, label: '16 steps' },
          { value: 32, label: '32 steps' },
        ]}
        onChange={(v) => setSteps(v)}
      />
      <button className="rounded px-2 py-1 text-[10px] text-muted ring-1 ring-edge hover:text-text" onClick={clearPattern}>
        Clear
      </button>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <button
          className="rounded bg-cyan/15 px-3 py-1.5 text-[11px] font-semibold text-cyan ring-1 ring-cyan/40 hover:bg-cyan/25"
          title="New DAW drum track with this kit and a 4-bar clip of this pattern"
          onClick={() => {
            useDawStore.getState().addDrumPatternTrack(useInstrumentsStore.getState().pattern, useInstrumentsStore.getState().kit, 4);
            notify('success', 'Added a drum track with 4 bars of this beat');
            setWorkspace('daw');
          }}
        >
          Send to DAW
        </button>
        <div className="flex items-center overflow-hidden rounded ring-1 ring-amber/40">
          <button className="bg-amber/15 px-3 py-1.5 text-[11px] font-semibold text-amber hover:bg-amber/25" onClick={() => void bounce('sampler')} title="Render the pattern and load it on a DJ sampler pad">
            Bounce to DJ sampler
          </button>
          <select className="bg-panel-2 px-1 py-1.5 text-[11px] text-amber" value={slot} onChange={(e) => setSlot(Number(e.target.value))}>
            {Array.from({ length: 16 }, (_, i) => (
              <option key={i} value={i}>
                Slot {i + 1}
              </option>
            ))}
          </select>
        </div>
        <button className="rounded px-2 py-1.5 text-[11px] text-text ring-1 ring-edge hover:bg-panel-2" onClick={() => void bounce('library')} title="Render the loop into the DJ library">
          To library
        </button>
        <button className="rounded px-2 py-1.5 text-[11px] text-text ring-1 ring-edge hover:bg-panel-2" onClick={() => void download()}>
          WAV
        </button>
      </div>
    </div>
  );
}

/** Module 4: PolySynth and 16-pad drum sampler with step sequencer, played from MIDI, the keyboard or the screen. */
export function InstrumentsWorkspace() {
  useRack();
  const tab = useInstrumentsStore((s) => s.tab);
  const setTab = useInstrumentsStore((s) => s.setTab);
  const synth = useInstrumentsStore((s) => s.synth);
  const setSynth = useInstrumentsStore((s) => s.setSynth);
  const kit = useInstrumentsStore((s) => s.kit);
  const setKit = useInstrumentsStore((s) => s.setKit);
  const selectedPad = useInstrumentsStore((s) => s.selectedPad);
  const selectPad = useInstrumentsStore((s) => s.selectPad);
  const setWorkspace = useAppStore((s) => s.setWorkspace);

  const [, setKeysReady] = useState(false);
  useEffect(() => {
    void Rack.init();
    void KeysRack.init().then(() => setKeysReady(true));
  }, []);

  // Notes (MIDI keyboard, computer keys, on-screen piano) play the visible instrument.
  useEffect(
    () =>
      noteInput.subscribe(
        (pitch, velocity, on) => {
          void AudioEngine.get().resume();
          const tab = useInstrumentsStore.getState().tab;
          if (tab === 'keys') return; // the Keys studio's own rack plays these (KeysRack)
          if (tab === 'synth') {
            if (on) Rack.synth?.noteOn(pitch, velocity);
            else Rack.synth?.noteOff(pitch);
          } else if (on) {
            const pad = pitchToPad(pitch);
            selectPad(pad);
            Rack.drums?.trigger(pad, velocity);
          }
        },
        { computerKeyboard: true },
      ),
    [selectPad],
  );
  useEffect(() => () => Rack.synth?.allNotesOff(), []);

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
      <div className="flex items-center gap-3 rounded-xl bg-panel px-4 py-2 ring-1 ring-edge">
        <Segmented
          value={tab}
          options={[
            { value: 'keys', label: 'Piano & Keys' },
            { value: 'synth', label: 'PolySynth' },
            { value: 'drums', label: 'Drum Sampler' },
          ]}
          onChange={(t) => {
            Rack.synth?.allNotesOff();
            if (t !== 'keys' && useKeysStore.getState().monitor === 'tab') KeysRack.allNotesOff();
            setTab(t);
          }}
        />
        <span className="text-[10px] text-muted">
          {tab === 'keys' ? '15 layered piano / keys engines · sustain pedal · Piano FX · capture & bounce' : tab === 'synth' ? 'Subtractive / FM synth · up to 32 voices · unison ×7' : '16 pads · step sequencer · slicing'}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {tab === 'synth' && (
            <button
              className="rounded bg-cyan/15 px-3 py-1.5 text-[11px] font-semibold text-cyan ring-1 ring-cyan/40 hover:bg-cyan/25"
              title="New DAW synth track with this sound, armed for recording"
              onClick={() => {
                const dawState = useDawStore.getState();
                const id = dawState.addTrack('synth', { params: synth });
                dawState.patchTrack(id, { armed: true });
                notify('success', 'Added an armed synth track with this sound — press Record in the DAW');
                setWorkspace('daw');
              }}
            >
              New DAW track
            </button>
          )}
          <LevelMeter meter={tab === 'keys' ? KeysRack.meter : Rack.meter} height={26} width={10} segments={8} />
        </div>
      </div>

      {tab === 'keys' ? (
        <KeysStudio />
      ) : tab === 'synth' ? (
        <>
          <div className="rounded-xl bg-panel p-3 ring-1 ring-edge">
            <SynthEditor params={synth} onChange={(p) => setSynth(p)} />
          </div>
          <div className="rounded-xl bg-panel p-3 ring-1 ring-edge">
            <PianoKeyboard octaves={4} />
          </div>
        </>
      ) : (
        <>
          <div className="rounded-xl bg-panel p-3 ring-1 ring-edge">
            <DrumKitEditor
              kit={kit}
              onChange={(k) => setKit(k)}
              sampler={Rack.drums}
              selected={selectedPad}
              onSelect={selectPad}
              onTrigger={(pad, velocity) => {
                void AudioEngine.get().resume();
                Rack.drums?.trigger(pad, velocity);
              }}
            />
          </div>
          <div className="flex flex-col gap-3 rounded-xl bg-panel p-3 ring-1 ring-edge">
            <SequencerBar />
            <StepSequencer />
          </div>
        </>
      )}
    </div>
  );
}
