import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Segmented } from '@/components/instruments/ParamKnob';
import { AudioEngine, LATENCY_KEY, storedLatencyChoice, type LatencyChoice } from '@/engine/AudioEngine';
import { applyVelocityCurve, keyboardInput, type VelocityCurve } from '@/midi/keyboardInput';
import { useKeysStore, type MonitorMode } from '@/store/keysStore';
import { KeysRack } from '@/studio/keys/KeysRack';

function useKeyboardState() {
  return useSyncExternalStore(
    (cb) => keyboardInput.onState(cb),
    () => `${keyboardInput.status}|${JSON.stringify(keyboardInput.settings)}|${keyboardInput.ports.map((p) => p.id + p.state).join(',')}|${JSON.stringify(keyboardInput.controllers)}`,
  );
}

/** Lights for ~120 ms after any accepted MIDI message. */
function ActivityLed() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let last = keyboardInput.activity;
    let litUntil = 0;
    let raf = 0;
    const loop = () => {
      const now = performance.now();
      if (keyboardInput.activity !== last) {
        last = keyboardInput.activity;
        litUntil = now + 120;
      }
      if (ref.current) ref.current.style.opacity = now < litUntil ? '1' : '0.18';
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <span ref={ref} className="h-2.5 w-2.5 rounded-full bg-lime shadow-[0_0_8px_var(--color-lime)]" style={{ opacity: 0.18 }} data-testid="midi-activity" title="MIDI activity" />;
}

function CurveGraph({ curve, fixed }: { curve: VelocityCurve; fixed: number }) {
  const points = Array.from({ length: 33 }, (_, i) => {
    const v = (i / 32) * 127;
    return `${(i / 32) * 60},${30 - (applyVelocityCurve(Math.max(1, v), curve, fixed) / 127) * 30}`;
  }).join(' ');
  return (
    <svg width={60} height={30} className="rounded bg-bg ring-1 ring-edge" aria-label="Velocity curve">
      <polyline points={points} fill="none" stroke="var(--color-cyan)" strokeWidth={1.5} />
    </svg>
  );
}

const Bar = ({ label, value, bipolar = false }: { label: string; value: number; bipolar?: boolean }) => (
  <div className="flex items-center gap-1.5">
    <span className="w-12 text-[9px] uppercase tracking-wider text-muted">{label}</span>
    <div className="relative h-1.5 flex-1 overflow-hidden rounded bg-bg ring-1 ring-edge">
      {bipolar ? (
        <div className="absolute top-0 h-full bg-magenta" style={{ left: `${50 + Math.min(0, value) * 50}%`, width: `${Math.abs(value) * 50}%` }} />
      ) : (
        <div className="h-full bg-cyan" style={{ width: `${value * 100}%` }} />
      )}
    </div>
  </div>
);

const LATENCIES: { value: LatencyChoice; label: string }[] = [
  { value: 'interactive', label: 'Lowest (interactive)' },
  { value: '0.005', label: '5 ms buffer' },
  { value: '0.010', label: '10 ms buffer' },
  { value: '0.020', label: '20 ms buffer' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'playback', label: 'Safe (playback)' },
];

/** Hardware input routing: device, channel, velocity curve, timing, latency, activity and controllers, panic. */
export function MidiInputPanel() {
  useKeyboardState();
  const monitor = useKeysStore((s) => s.monitor);
  const setKeys = useKeysStore((s) => s.set);
  const { settings, ports, status, controllers } = keyboardInput;
  const [latency, setLatency] = useState<LatencyChoice>(storedLatencyChoice());
  const [applied] = useState<LatencyChoice>(storedLatencyChoice());
  const ctx = AudioEngine.get().ctx;
  const measured = ((ctx.baseLatency ?? 0) + ((ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0)) * 1000;
  useEffect(() => {
    void keyboardInput.start();
  }, []);
  const select = 'w-full rounded bg-panel-2 px-1.5 py-1 text-[11px] text-text ring-1 ring-edge';
  const label = 'text-[9px] font-semibold uppercase tracking-wider text-muted';

  return (
    <div className="flex flex-col gap-2.5" data-testid="midi-input-panel">
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-bold text-text">MIDI input</span>
        <ActivityLed />
        <span className="truncate text-[9px] text-muted">{status === 'unsupported' ? 'Web MIDI unavailable' : status === 'denied' ? 'MIDI access denied' : keyboardInput.lastDevice || `${ports.filter((p) => p.state === 'connected').length} keyboard(s)`}</span>
        <button
          className="ml-auto rounded bg-danger/15 px-2 py-0.5 text-[10px] font-bold text-danger ring-1 ring-danger/50 hover:bg-danger/25"
          onClick={() => keyboardInput.panic()}
          title="All notes off, pedal up, controllers reset"
          data-testid="keys-panic"
        >
          PANIC
        </button>
      </div>
      <label className="flex flex-col gap-1">
        <span className={label}>Device</span>
        <select className={select} value={settings.device} onChange={(e) => keyboardInput.update({ device: e.target.value })}>
          <option value="all">All devices</option>
          {ports.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.state !== 'connected' ? ' (disconnected)' : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className={label}>Channel</span>
        <select className={select} value={settings.channel} onChange={(e) => keyboardInput.update({ channel: Number(e.target.value) })}>
          <option value={-1}>Omni (all channels)</option>
          {Array.from({ length: 16 }, (_, i) => (
            <option key={i} value={i}>
              Channel {i + 1}
            </option>
          ))}
        </select>
      </label>
      <div className="flex flex-col gap-1">
        <span className={label}>Velocity curve</span>
        <div className="flex items-center gap-2">
          <Segmented
            value={settings.curve}
            options={[
              { value: 'soft', label: 'Soft' },
              { value: 'linear', label: 'Linear' },
              { value: 'hard', label: 'Hard' },
              { value: 'fixed', label: 'Fixed' },
            ]}
            onChange={(curve) => keyboardInput.update({ curve })}
          />
          <CurveGraph curve={settings.curve} fixed={settings.fixedVelocity} />
        </div>
        {settings.curve === 'fixed' && (
          <label className="flex items-center gap-2 text-[10px] text-muted">
            Fixed
            <input type="range" min={1} max={127} value={settings.fixedVelocity} onChange={(e) => keyboardInput.update({ fixedVelocity: Number(e.target.value) })} className="flex-1 accent-cyan" />
            <span className="w-6 font-mono text-text">{settings.fixedVelocity}</span>
          </label>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <span className={label}>Timing</span>
        <Segmented
          value={settings.timing}
          options={[
            { value: 'direct', label: 'Direct', title: 'Play each note the moment it arrives (lowest latency)' },
            { value: 'stable', label: 'Stable', title: 'Schedule notes at their MIDI timestamps plus a constant latency (no jitter)' },
          ]}
          onChange={(timing) => keyboardInput.update({ timing })}
        />
        {settings.timing === 'stable' && <span className="text-[9px] text-muted">Jitter buffer ≈ {KeysRack.stableLatencyMs.toFixed(1)} ms</span>}
      </div>
      <label className="flex flex-col gap-1">
        <span className={label}>Audio buffer (latency)</span>
        <select
          className={select}
          value={latency}
          onChange={(e) => {
            const value = e.target.value as LatencyChoice;
            setLatency(value);
            try {
              localStorage.setItem(LATENCY_KEY, value);
            } catch {
              // storage unavailable
            }
          }}
        >
          {LATENCIES.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>
        <span className="text-[9px] text-muted">
          Output latency now ≈ {measured.toFixed(1)} ms
          {latency !== applied && (
            <button className="ml-2 text-amber underline" onClick={() => location.reload()}>
              Restart audio to apply
            </button>
          )}
        </span>
      </label>
      <div className="flex flex-col gap-1">
        <span className={label}>Monitoring</span>
        <Segmented
          value={monitor}
          options={[
            { value: 'tab' as MonitorMode, label: 'This tab', title: 'Play the keys while this tab is open' },
            { value: 'always' as MonitorMode, label: 'Always', title: 'Keep playing the keys from any workspace (e.g. over the DJ decks)' },
            { value: 'off' as MonitorMode, label: 'Off' },
          ]}
          onChange={(m) => setKeys({ monitor: m })}
        />
      </div>
      <div className="flex flex-col gap-1 rounded-lg bg-bg/60 p-2 ring-1 ring-edge">
        <div className="flex items-center gap-1.5">
          <span className="w-12 text-[9px] uppercase tracking-wider text-muted">Pedal</span>
          <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${controllers.sustain ? 'bg-amber text-bg' : 'text-muted ring-1 ring-edge'}`} data-testid="sustain-indicator">
            {controllers.sustain ? 'SUSTAIN' : 'UP'}
          </span>
        </div>
        <Bar label="Mod" value={controllers.mod} />
        <Bar label="Expr" value={controllers.expression} />
        <Bar label="Bend" value={controllers.bend} bipolar />
      </div>
    </div>
  );
}
