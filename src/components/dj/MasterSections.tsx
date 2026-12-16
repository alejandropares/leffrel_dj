import { useEffect, useState } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { CueOutput } from '@/engine/CueOutput';
import { CROSSFADER_CURVES } from '@/engine/dsp';
import { BEAT_FX_BEATS, BEAT_FX_LABELS, BEAT_FX_TYPES } from '@/engine/fx/BeatFx';
import { COLOR_FX_TYPES, FLX10_COLOR_FX_TYPES, type ColorFxType } from '@/engine/fx/ColorFx';
import { Fader } from '@/components/controls/Fader';
import { Knob } from '@/components/controls/Knob';
import { LevelMeter } from '@/components/controls/LevelMeter';
import { FLX10_BEAT_FX_DIAL } from '@/midi/profiles';
import { notify } from '@/store/appStore';
import { applyBeatFx, setColorFxType, ui } from '@/store/controlRouter';
import { BEAT_FX_TARGETS, useDjStore } from '@/store/djStore';
import { DECK_COLORS } from './DeckWaveforms';
import { BrowseEncoder, Btn, Section, Silk } from './hardware/parts';

const BEAT_LABEL = (b: number) => (b >= 1 ? `${b}` : b === 0.75 ? '3/4' : `1/${Math.round(1 / b)}`);
const CFX_LABELS: Record<ColorFxType, string> = {
  space: 'Space',
  'dub-echo': 'Dub Echo',
  sweep: 'Sweep',
  noise: 'Noise',
  crush: 'Crush',
  filter: 'Filter',
  pitch: 'Pitch',
  smart: 'Smart',
};
const selectClass = 'rounded bg-[#0b0c11] px-1 py-1 text-[10px] text-text ring-1 ring-[#2a2e40]';

/** Beat FX section. The FLX10 variant has the OLED parameter screen and the 7-position CH SELECT. */
export function BeatFxPanel({ variant }: { variant: 'flx4' | 'flx10' }) {
  const fx = useDjStore((s) => s.beatFx);
  const [bpm, setBpm] = useState(120);
  useEffect(() => AudioEngine.get().clock.onTempo(setBpm), []);
  const beats = BEAT_FX_BEATS[fx.beatsIndex]!;
  const ms = Math.round((60 / bpm) * beats * 1000);
  const targets: readonly (readonly [string, number])[] =
    variant === 'flx10' ? BEAT_FX_TARGETS.map((t, i) => [t, i] as const) : [['CH1', 0], ['CH2', 1], ['CH1&2', 4]];
  const types: readonly (typeof BEAT_FX_TYPES)[number][] = variant === 'flx10' ? FLX10_BEAT_FX_DIAL : BEAT_FX_TYPES;

  return (
    <Section label="Beat FX">
      <div className="flex items-center gap-2.5">
        <div className="oled flex h-[52px] w-48 flex-col justify-center rounded-md px-2.5 text-[11px] ring-1 ring-[#1c2a33]">
          <div className="flex justify-between">
            <span className="font-bold">{BEAT_FX_LABELS[fx.type]}</span>
            <span className={fx.enabled ? 'text-danger' : 'text-cyan'}>{fx.enabled ? 'ON' : BEAT_FX_TARGETS[fx.channel]}</span>
          </div>
          <div className="flex justify-between text-[10px] text-[#8fd8e6]">
            <span>{BEAT_LABEL(beats)} BEAT</span>
            <span>{ms} ms</span>
            {variant === 'flx10' && <span>{bpm.toFixed(1)}</span>}
          </div>
          <div className="mt-1 h-1 rounded bg-[#10202a]">
            <div className="h-1 rounded bg-cyan" style={{ width: `${fx.level * 100}%` }} />
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5">
            <select
              className={selectClass}
              value={fx.type}
              title={variant === 'flx10' ? 'BEAT FX SELECT' : 'FX SELECT'}
              onChange={(e) => {
                useDjStore.getState().patchBeatFx({ type: e.target.value as (typeof types)[number] });
                applyBeatFx();
              }}
            >
              {types.map((t) => (
                <option key={t} value={t}>
                  {BEAT_FX_LABELS[t]}
                </option>
              ))}
            </select>
            <select
              className={selectClass}
              value={fx.channel}
              onChange={(e) => ui('beatFxChannel', 1, undefined, Number(e.target.value))}
              title={variant === 'flx10' ? 'BEAT FX CH SELECT' : 'FX CH SELECT (CH1&CH2 = master)'}
            >
              {targets.map(([label, i]) => (
                <option key={label} value={i} disabled={label === 'MIC'}>
                  {label}
                  {label === 'MIC' ? ' (hardware)' : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-1.5">
            <Btn control="beatFxBeatDown" className="px-2 py-1" pressOnly>
              ◀ Beat
            </Btn>
            <Btn control="beatFxBeatUp" className="px-2 py-1" pressOnly>
              Beat ▶
            </Btn>
          </div>
        </div>
        <Knob label="Level/Depth" value={fx.level} onChange={(v) => ui('beatFxLevel', v)} size={34} color="var(--color-cyan)" defaultValue={0.5} />
        <div className="flex flex-col gap-1.5">
          <Btn control="beatFxOn" color="danger" lit={fx.enabled} className="px-3 py-1.5" pressOnly title="FX ON/OFF">
            On/Off
          </Btn>
          <Btn control="beatFxRelease" color="amber" className="px-2 py-0.5 text-[9px]" pressOnly title="RELEASE FX (SHIFT + ON/OFF): echo out over 4 beats">
            Release
          </Btn>
        </div>
      </div>
    </Section>
  );
}

/** Main output and headphone device pickers (an app setting, not a hardware control). */
export function OutputSelect() {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [main, setMain] = useState('default');
  const [headphones, setHeadphones] = useState('');
  const [on34, setOn34] = useState(false);
  const engine = AudioEngine.get();
  useEffect(() => {
    CueOutput.listOutputDevices().then(setDevices).catch(() => setDevices([]));
  }, []);
  const cls = 'w-44 truncate rounded bg-panel-2 px-1 py-0.5 text-[10px] text-muted ring-1 ring-edge';
  return (
    <div className="flex items-center gap-1.5">
      <select
        className={cls}
        value={main}
        title="Main output. A 4-channel device (DJ controller interface) gets the headphones on outputs 3/4."
        onChange={(e) => {
          const id = e.target.value;
          setMain(id);
          engine
            .setOutputDevice(id)
            .then((status) => {
              setOn34(status.headphonesOn34);
              notify('info', status.headphonesOn34 ? 'Master on outputs 1/2, headphones on 3/4' : `Output: ${status.channels} channels`);
            })
            .catch((error: Error) => notify('error', error.message));
        }}
      >
        <option value="default">Output: system default</option>
        {devices.map((d) => (
          <option key={d.deviceId} value={d.deviceId}>
            Output: {d.label || d.deviceId.slice(0, 8)}
          </option>
        ))}
      </select>
      {on34 ? (
        <span className="text-[10px] text-lime">Headphones → outputs 3/4</span>
      ) : (
        <select
          className={cls}
          value={headphones}
          title="Headphone (cue) output device"
          onChange={(e) => {
            const id = e.target.value;
            setHeadphones(id);
            engine.cue.setOutputDevice(id || null).catch((error: Error) => notify('error', error.message));
          }}
        >
          <option value="">Headphones: off</option>
          {devices.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              Headphones: {d.label || d.deviceId.slice(0, 8)}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

/** Top of the mixer: BROWSE, LOAD buttons, master level and MASTER CUE (+ FLX4 Smart buttons). */
export function MixerHead({ variant, channelOrder }: { variant: 'flx4' | 'flx10'; channelOrder: number[] }) {
  const s = useDjStore();
  const engine = AudioEngine.get();
  const load = (d: number) => (
    <Btn key={d} control="load" deck={d} color="white" className="px-1.5 py-1 text-[9px]" pressOnly title={`LOAD ${d + 1} (SHIFT: instant double)`}>
      <span style={{ color: DECK_COLORS[d] }}>Load {d + 1}</span>
    </Btn>
  );
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex items-center gap-2.5">
        {variant === 'flx4' && load(0)}
        <BrowseEncoder />
        {variant === 'flx4' && load(1)}
        {variant === 'flx10' && (
          <div className="flex flex-col gap-1">
            <Btn control="back" color="white" className="px-1.5 py-0.5 text-[9px]" pressOnly>
              Back
            </Btn>
            <Btn control="view" color="white" className="px-1.5 py-0.5 text-[9px]" pressOnly>
              View
            </Btn>
          </div>
        )}
        <div className="mx-1 h-12 w-px bg-[#262a3a]" />
        <LevelMeter meter={engine.ready ? engine.masterMeter : null} height={48} width={10} segments={10} />
        <Knob label="Master" value={s.masterLevel} onChange={(v) => ui('masterLevel', v)} size={36} color="#e6e8f0" defaultValue={0.8} />
        {variant === 'flx10' && <Knob label="Booth" value={s.boothLevel} onChange={(v) => ui('boothLevel', v)} size={30} color="#e6e8f0" title="BOOTH (hardware output)" />}
        <Btn control="masterCue" color="amber" lit={s.masterCue} className="px-2 py-1 text-[9px]" pressOnly title="MASTER CUE: hear the master in the headphones">
          Master Cue
        </Btn>
      </div>
      {variant === 'flx10' ? (
        <div className="flex gap-1.5">{channelOrder.map(load)}</div>
      ) : (
        <div className="flex items-center gap-1.5">
          <Btn control="smartCfx" color="magenta" lit={s.smartCfx} className="px-2 py-1 text-[9px]" pressOnly title="SMART CFX (SHIFT: next CFX type)">
            Smart CFX
          </Btn>
          <Btn control="smartFader" color="cyan" lit={s.smartFader} className="px-2 py-1 text-[9px]" pressOnly title="SMART FADER (SHIFT: crossfader curve)">
            Smart Fader
          </Btn>
        </div>
      )}
    </div>
  );
}

/** Bottom of the mixer: Sound Color FX selection, FX part (FLX10), crossfader, headphones, mic and sampler. */
export function MixerFoot({ variant }: { variant: 'flx4' | 'flx10' }) {
  const s = useDjStore();
  const engine = AudioEngine.get();
  const cfxTypes = variant === 'flx10' ? FLX10_COLOR_FX_TYPES : COLOR_FX_TYPES;

  return (
    <div className="flex w-full flex-col items-center gap-2.5">
      {variant === 'flx10' ? (
        <div className="flex flex-col items-center gap-1.5">
          <Section label="Sound Color FX">
            <div className="grid grid-cols-6 gap-1">
              {cfxTypes.map((t, i) => (
                <Btn key={t} control="colorFxSelect" index={i} color="magenta" lit={s.colorFxType === t} className="px-1 py-0.5 text-[8px]" pressOnly>
                  {CFX_LABELS[t]}
                </Btn>
              ))}
            </div>
          </Section>
          <Section label="FX Part Select">
            <div className="flex gap-1" title="Color FX and the channel Beat FX act only on this stem part">
              {(['Vocal', 'Drums', 'Inst'] as const).map((label, i) => (
                <Btn key={label} control="fxPartSelect" index={i} color="lime" lit={s.fxPart === i} className="px-2 py-0.5 text-[9px]" pressOnly>
                  {label}
                </Btn>
              ))}
            </div>
          </Section>
        </div>
      ) : (
        <label className="flex items-center gap-1.5">
          <Silk>CFX</Silk>
          <select className={selectClass} value={s.smartCfx ? 'smart' : s.colorFxType} onChange={(e) => setColorFxType(e.target.value as ColorFxType)} title="Sound Color FX type">
            {cfxTypes.map((t) => (
              <option key={t} value={t}>
                {CFX_LABELS[t]}
              </option>
            ))}
            {s.smartCfx && <option value="smart">Smart</option>}
          </select>
        </label>
      )}
      <div className="flex flex-col items-center gap-1">
        <Fader orientation="horizontal" value={s.crossfader} onChange={(v) => ui('crossfader', v)} length={200} centerMark defaultValue={0.5} color="var(--color-amber)" />
        <div className="flex items-center gap-2">
          <Silk>Crossfader</Silk>
          <button
            className="rounded px-1.5 py-0.5 text-[9px] text-muted ring-1 ring-edge hover:text-text"
            title="Crossfader curve (SHIFT + SMART FADER on the FLX4)"
            onClick={() => {
              const next = CROSSFADER_CURVES[(CROSSFADER_CURVES.indexOf(s.crossfaderCurve) + 1) % CROSSFADER_CURVES.length]!;
              engine.setCrossfaderCurve(next);
              s.set({ crossfaderCurve: next });
            }}
          >
            Curve: {s.crossfaderCurve}
          </button>
        </div>
      </div>
      <div className="flex items-end gap-3 border-t border-[#232637] pt-2">
        <Knob label="HP Mix" value={s.headphoneMix} onChange={(v) => ui('headphoneMix', v)} size={28} color="var(--color-amber)" title="Headphones: cue ↔ master" />
        <Knob label="HP Level" value={s.headphoneLevel} onChange={(v) => ui('headphoneLevel', v)} size={28} color="var(--color-amber)" />
        {variant === 'flx10' && (
          <div className="flex flex-col items-center gap-1">
            <Knob label="Sampler" value={s.samplerVolume} onChange={(v) => ui('samplerVolume', v)} size={28} color="var(--color-cyan)" />
            <Btn control="samplerCue" color="amber" lit={s.samplerCue} className="px-1.5 py-0.5 text-[8px]" pressOnly>
              Cue
            </Btn>
          </div>
        )}
        <div className="flex items-end gap-1.5" title="Microphone: mixed by the controller's own hardware; shown here for reference">
          <Knob label="Mic" value={s.mic.level} onChange={(v) => ui('micLevel', v)} size={24} color="#9aa0b8" defaultValue={0} />
          {variant === 'flx10' && (
            <>
              <Knob label="Hi" value={s.mic.eqHigh} onChange={(v) => ui('micEqHigh', v)} size={20} color="#9aa0b8" bipolar />
              <Knob label="Low" value={s.mic.eqLow} onChange={(v) => ui('micEqLow', v)} size={20} color="#9aa0b8" bipolar />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
