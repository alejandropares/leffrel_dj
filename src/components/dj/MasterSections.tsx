import { useEffect, useState } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { CueOutput } from '@/engine/CueOutput';
import { CROSSFADER_CURVES } from '@/engine/dsp';
import { BEAT_FX_BEATS, BEAT_FX_LABELS, BEAT_FX_TYPES } from '@/engine/fx/BeatFx';
import { COLOR_FX_TYPES, FLX10_COLOR_FX_TYPES, type ColorFxType } from '@/engine/fx/ColorFx';
import { Fader } from '@/components/controls/Fader';
import { HwButton } from '@/components/controls/HwButton';
import { Knob } from '@/components/controls/Knob';
import { LevelMeter } from '@/components/controls/LevelMeter';
import { FLX10_BEAT_FX_DIAL } from '@/midi/profiles';
import { notify } from '@/store/appStore';
import { applyBeatFx, setColorFxType, ui } from '@/store/controlRouter';
import { BEAT_FX_TARGETS, useDjStore } from '@/store/djStore';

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

/** Beat FX strip. The FLX10 variant has the OLED parameter screen and the 7-position CH SELECT. */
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
    <div className="flex items-center gap-2 rounded-lg bg-panel px-3 py-1.5 ring-1 ring-edge">
      <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Beat FX</span>
      {variant === 'flx10' ? (
        <div className="oled flex h-12 w-52 flex-col justify-center rounded px-3 text-[11px] ring-1 ring-[#1c2a33]">
          <div className="flex justify-between">
            <span className="font-bold">{BEAT_FX_LABELS[fx.type]}</span>
            <span className="text-cyan">{BEAT_FX_TARGETS[fx.channel]}</span>
          </div>
          <div className="flex justify-between text-[10px] text-[#8fd8e6]">
            <span>{BEAT_LABEL(beats)} BEAT</span>
            <span>{ms} ms</span>
            <span>{bpm.toFixed(1)} BPM</span>
          </div>
          <div className="mt-1 h-1 rounded bg-[#10202a]">
            <div className="h-1 rounded bg-cyan" style={{ width: `${fx.level * 100}%` }} />
          </div>
        </div>
      ) : (
        <div className="w-36 rounded bg-[#05060a] px-2 py-1 font-mono text-[10px] text-cyan">
          {BEAT_FX_LABELS[fx.type]} · {BEAT_LABEL(beats)}
        </div>
      )}
      <select
        className="rounded bg-panel-2 px-1 py-1 text-[10px] text-text ring-1 ring-edge"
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
      <HwButton className="px-2 py-1" onPress={(v) => v && ui('beatFxBeatDown', 1)}>
        ◀ Beat
      </HwButton>
      <HwButton className="px-2 py-1" onPress={(v) => v && ui('beatFxBeatUp', 1)}>
        Beat ▶
      </HwButton>
      <select
        className="rounded bg-panel-2 px-1 py-1 text-[10px] text-text ring-1 ring-edge"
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
      <Knob label="Level/Depth" value={fx.level} onChange={(v) => ui('beatFxLevel', v)} size={30} color="var(--color-cyan)" defaultValue={0.5} />
      <HwButton className="px-3 py-2" color="danger" lit={fx.enabled} onPress={(v) => v && ui('beatFxOn', 1)} title="FX ON/OFF">
        On/Off
      </HwButton>
      <HwButton className="px-2 py-2" color="amber" onPress={(v) => v && ui('beatFxRelease', 1, undefined, undefined, { shift: true })} title="Release FX (SHIFT + ON/OFF): echo out over 4 beats">
        Release
      </HwButton>
    </div>
  );
}

function OutputSelect() {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [main, setMain] = useState('default');
  const [headphones, setHeadphones] = useState('');
  const [on34, setOn34] = useState(false);
  const engine = AudioEngine.get();
  useEffect(() => {
    CueOutput.listOutputDevices().then(setDevices).catch(() => setDevices([]));
  }, []);
  return (
    <div className="flex flex-col gap-1">
      <select
        className="w-44 truncate rounded bg-panel-2 px-1 py-0.5 text-[9px] text-muted ring-1 ring-edge"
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
        <span className="text-[9px] text-lime">Headphones → outputs 3/4</span>
      ) : (
        <select
          className="w-44 truncate rounded bg-panel-2 px-1 py-0.5 text-[9px] text-muted ring-1 ring-edge"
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

/** Master / headphone / sampler section, Sound Color FX selection, FX part, crossfader. */
export function MasterSection({ variant }: { variant: 'flx4' | 'flx10' }) {
  const s = useDjStore();
  const engine = AudioEngine.get();
  const cfxTypes = variant === 'flx10' ? FLX10_COLOR_FX_TYPES : COLOR_FX_TYPES;

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex items-end gap-3">
        <LevelMeter meter={engine.ready ? engine.masterMeter : null} height={44} width={12} segments={10} />
        <Knob label="Master" value={s.masterLevel} onChange={(v) => ui('masterLevel', v)} size={32} color="#e6e8f0" defaultValue={0.8} />
        <Knob label="HP Mix" value={s.headphoneMix} onChange={(v) => ui('headphoneMix', v)} size={28} color="var(--color-amber)" />
        <Knob label="HP Lvl" value={s.headphoneLevel} onChange={(v) => ui('headphoneLevel', v)} size={28} color="var(--color-amber)" />
        {variant === 'flx10' && <Knob label="Sampler" value={s.samplerVolume} onChange={(v) => ui('samplerVolume', v)} size={28} color="var(--color-cyan)" />}
      </div>
      <div className="flex items-center gap-1.5">
        <HwButton className="px-2 py-1" color="amber" lit={s.masterCue} onPress={(v) => v && ui('masterCue', 1)}>
          Master Cue
        </HwButton>
        {variant === 'flx10' && (
          <HwButton className="px-2 py-1" color="amber" lit={s.samplerCue} onPress={(v) => v && ui('samplerCue', 1)}>
            Sampler Cue
          </HwButton>
        )}
      </div>
      <OutputSelect />
      {variant === 'flx4' ? (
        <div className="flex items-center gap-1.5">
          <HwButton className="px-2 py-1" color="magenta" lit={s.smartCfx} onPress={(v) => v && ui('smartCfx', 1)} title="SMART CFX (SHIFT: next CFX type)">
            Smart CFX
          </HwButton>
          <HwButton className="px-2 py-1" color="cyan" lit={s.smartFader} onPress={(v) => v && ui('smartFader', 1)} title="SMART FADER (SHIFT: crossfader curve)">
            Smart Fader
          </HwButton>
          <select
            className="rounded bg-panel-2 px-1 py-1 text-[10px] text-text ring-1 ring-edge"
            value={s.smartCfx ? 'smart' : s.colorFxType}
            onChange={(e) => setColorFxType(e.target.value as ColorFxType)}
            title="Sound Color FX type"
          >
            {cfxTypes.map((t) => (
              <option key={t} value={t}>
                CFX: {CFX_LABELS[t]}
              </option>
            ))}
            {s.smartCfx && <option value="smart">CFX: Smart</option>}
          </select>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-1" title="SOUND COLOR FX">
            {cfxTypes.map((t, i) => (
              <HwButton key={t} className="px-1.5 py-0.5 text-[9px]" color="magenta" lit={s.colorFxType === t && t !== 'filter'} onPress={(v) => v && ui('colorFxSelect', 1, undefined, i)}>
                {CFX_LABELS[t]}
              </HwButton>
            ))}
          </div>
          <div className="flex items-center gap-1" title="FX PART SELECT: Color FX and the channel Beat FX act only on this stem part">
            <span className="text-[9px] uppercase text-muted">FX part</span>
            {(['Vocal', 'Drums', 'Inst'] as const).map((label, i) => (
              <HwButton key={label} className="px-1.5 py-0.5 text-[9px]" color="lime" lit={s.fxPart === i} onPress={(v) => v && ui('fxPartSelect', 1, undefined, i)}>
                {label}
              </HwButton>
            ))}
          </div>
        </>
      )}
      <div className="flex items-center gap-2">
        <Fader orientation="horizontal" value={s.crossfader} onChange={(v) => ui('crossfader', v)} length={190} centerMark defaultValue={0.5} color="var(--color-amber)" label="Crossfader" />
        <button
          className="rounded px-1.5 py-0.5 text-[9px] text-muted ring-1 ring-edge hover:text-text"
          title="Crossfader curve"
          onClick={() => {
            const next = CROSSFADER_CURVES[(CROSSFADER_CURVES.indexOf(s.crossfaderCurve) + 1) % CROSSFADER_CURVES.length]!;
            engine.setCrossfaderCurve(next);
            s.set({ crossfaderCurve: next });
          }}
        >
          {s.crossfaderCurve}
        </button>
      </div>
    </div>
  );
}
