import { useEffect, useSyncExternalStore } from 'react';
import { PianoKeyboard } from '@/components/instruments/PianoKeyboard';
import { keyboardInput } from '@/midi/keyboardInput';
import { KeysRack } from '@/studio/keys/KeysRack';
import { KeysCapturePanel } from './KeysCapturePanel';
import { KeysSoundEditor, PresetBrowser } from './KeysSoundPanel';
import { MidiInputPanel } from './MidiInputPanel';
import { PianoFxStrip } from './PianoFxStrip';

/** On-screen sustain pedal: hold to sustain (same path as CC 64 from a real pedal). */
function SustainPedal() {
  const down = useSyncExternalStore(
    (cb) => keyboardInput.onState(cb),
    () => keyboardInput.controllers.sustain,
  );
  const set = (value: boolean) => keyboardInput.dispatch({ type: 'sustain', down: value, value: value ? 1 : 0, channel: 0 });
  return (
    <button
      className={`h-full min-h-[60px] w-20 rounded-lg text-[10px] font-bold ring-1 transition-colors select-none ${down ? 'bg-amber text-bg ring-amber shadow-[0_0_12px_var(--color-amber)]' : 'text-muted ring-edge hover:text-text'}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        set(true);
      }}
      onPointerUp={() => set(false)}
      onPointerCancel={() => set(false)}
      title="Hold for sustain (or use a pedal on CC 64)"
      data-testid="keys-sustain-pedal"
    >
      SUSTAIN
      <br />
      <span className="font-normal">{down ? 'down' : 'hold'}</span>
    </button>
  );
}

/** Module 4 · Piano & Keys studio: MIDI input, layered keys engine, Piano FX, capture and bounce. */
export function KeysStudio() {
  useEffect(() => {
    void KeysRack.init();
  }, []);
  return (
    <div className="flex flex-col gap-3" data-testid="keys-studio">
      <div className="grid gap-3 xl:grid-cols-[250px_minmax(0,1fr)_340px] lg:grid-cols-[250px_minmax(0,1fr)]">
        <div className="rounded-xl bg-panel p-3 ring-1 ring-edge">
          <MidiInputPanel />
        </div>
        <div className="flex min-w-0 flex-col gap-3 rounded-xl bg-panel p-3 ring-1 ring-edge">
          <PresetBrowser />
          <KeysSoundEditor />
        </div>
        <div className="rounded-xl bg-panel p-3 ring-1 ring-edge lg:col-span-2 xl:col-span-1">
          <PianoFxStrip />
        </div>
      </div>
      <div className="rounded-xl bg-panel p-3 ring-1 ring-edge">
        <KeysCapturePanel />
      </div>
      <div className="flex items-stretch gap-3 rounded-xl bg-panel p-3 ring-1 ring-edge">
        <SustainPedal />
        <div className="min-w-0 flex-1">
          <PianoKeyboard octaves={5} height={100} />
        </div>
      </div>
    </div>
  );
}
