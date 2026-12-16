import { useEffect, useState } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { CueOutput } from '@/engine/CueOutput';
import { BEAT_FX_BEATS } from '@/engine/fx/BeatFx';
import { COLOR_FX_TYPES } from '@/engine/fx/ColorFx';
import { Fader } from '@/components/controls/Fader';
import { HwButton } from '@/components/controls/HwButton';
import { Knob } from '@/components/controls/Knob';
import { LevelMeter } from '@/components/controls/LevelMeter';
import { notify } from '@/store/appStore';
import { ui } from '@/store/controlRouter';
import { useDjStore } from '@/store/djStore';

const BEAT_LABEL = (b: number) => (b >= 1 ? `${b}` : b === 0.75 ? '3/4' : `1/${Math.round(1 / b)}`);
const FX_NAMES: Record<string, string> = { delay: 'DELAY', echo: 'ECHO', 'ping-pong': 'PING PONG', reverb: 'REVERB', flanger: 'FLANGER', phaser: 'PHASER' };

/** Beat FX strip. The FLX10 variant has the OLED parameter screen and channel select. */
export function BeatFxPanel({ variant, channels }: { variant: 'flx4' | 'flx10'; channels: number }) {
  const fx = useDjStore((s) => s.beatFx);
  const [bpm, setBpm] = useState(120);
  useEffect(() => {
    const engine = AudioEngine.get();
    return engine.clock.onTempo(setBpm);
  }, []);
  const beats = BEAT_FX_BEATS[fx.beatsIndex]!;
  const ms = Math.round((60 / bpm) * beats * 1000);
  const channelLabel = fx.channel >= 4 ? 'MST' : `CH${fx.channel + 1}`;

  return (
    <div className="flex items-center gap-2 rounded-lg bg-panel px-3 py-1.5 ring-1 ring-edge">
      <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Beat FX</span>
      {variant === 'flx10' ? (
        <div className="oled flex h-12 w-52 flex-col justify-center rounded px-3 text-[11px] ring-1 ring-[#1c2a33]">
          <div className="flex justify-between">
            <span className="font-bold">{FX_NAMES[fx.type]}</span>
            <span className="text-cyan">{channelLabel}</span>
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
        <div className="w-28 rounded bg-[#05060a] px-2 py-1 font-mono text-[10px] text-cyan">
          {FX_NAMES[fx.type]} · {BEAT_LABEL(beats)}
        </div>
      )}
      <HwButton className="px-2 py-1" onPress={(v) => v && ui('beatFxSelect', 1)}>
        FX Select
      </HwButton>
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
        title="FX channel select"
      >
        {Array.from({ length: channels }, (_, i) => (
          <option key={i} value={i}>
            CH{i + 1}
          </option>
        ))}
        <option value={4}>Master</option>
      </select>
      <Knob label="Level/Depth" value={fx.level} onChange={(v) => ui('beatFxLevel', v)} size={30} color="var(--color-cyan)" defaultValue={0.5} />
      <HwButton className="px-3 py-2" color="danger" lit={fx.enabled} onPress={(v) => v && ui('beatFxOn', 1)}>
        On/Off
      </HwButton>
    </div>
  );
}

/** Crossfader, master level/meter, headphone section and Smart CFX / Smart Fader / CFX type. */
export function MasterSection({ variant }: { variant: 'flx4' | 'flx10' }) {
  const s = useDjStore();
  const engine = AudioEngine.get();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [headphoneDevice, setHeadphoneDevice] = useState('');

  useEffect(() => {
    CueOutput.listOutputDevices().then(setDevices).catch(() => setDevices([]));
  }, []);

  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex items-end gap-3">
        <LevelMeter meter={engine.ready ? engine.masterMeter : null} height={44} width={12} segments={10} />
        <Knob label="Master" value={s.masterLevel} onChange={(v) => ui('masterLevel', v)} size={32} color="#e6e8f0" defaultValue={0.8} />
        <Knob label="HP Mix" value={s.headphoneMix} onChange={(v) => ui('headphoneMix', v)} size={28} color="var(--color-amber)" />
        <Knob label="HP Lvl" value={s.headphoneLevel} onChange={(v) => ui('headphoneLevel', v)} size={28} color="var(--color-amber)" />
      </div>
      <select
        className="w-40 truncate rounded bg-panel-2 px-1 py-0.5 text-[9px] text-muted ring-1 ring-edge"
        value={headphoneDevice}
        title="Headphone (cue) output device"
        onChange={(e) => {
          const id = e.target.value;
          setHeadphoneDevice(id);
          engine.cue.setOutputDevice(id || null).catch((error: Error) => notify('error', error.message));
        }}
      >
        <option value="">Headphones: off</option>
        {devices.map((d) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || `Output ${d.deviceId.slice(0, 6)}`}
          </option>
        ))}
      </select>
      <div className="flex items-center gap-1.5">
        {variant === 'flx4' ? (
          <>
            <HwButton className="px-2 py-1" color="magenta" lit={s.smartCfx} onPress={(v) => v && ui('smartCfx', 1)}>
              Smart CFX
            </HwButton>
            <HwButton className="px-2 py-1" color="cyan" lit={s.smartFader} onPress={(v) => v && ui('smartFader', 1)}>
              Smart Fader
            </HwButton>
          </>
        ) : null}
        <select
          className="rounded bg-panel-2 px-1 py-1 text-[10px] text-text ring-1 ring-edge"
          value={s.smartCfx ? 'smart' : s.colorFxType}
          onChange={(e) => ui('colorFxSelect', 1, undefined, COLOR_FX_TYPES.indexOf(e.target.value as (typeof COLOR_FX_TYPES)[number]))}
          title="Sound Color FX type"
        >
          {COLOR_FX_TYPES.map((t) => (
            <option key={t} value={t}>
              CFX: {t}
            </option>
          ))}
          {s.smartCfx && <option value="smart">CFX: smart</option>}
        </select>
      </div>
      <Fader orientation="horizontal" value={s.crossfader} onChange={(v) => ui('crossfader', v)} length={200} centerMark defaultValue={0.5} color="var(--color-amber)" label="Crossfader" />
    </div>
  );
}
