import { useRef } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { fitCanvas, formatTime, useAnimationFrame } from '@/lib/useAnimationFrame';
import { dispatchControl } from '@/store/controlRouter';
import { capturePointer } from '@/lib/pointer';

interface JogWheelProps {
  deck: number;
  size?: number;
  ticksPerRevolution: number;
  color?: string;
  /** FLX10-style on-jog display (BPM, time, waveform ring). */
  display?: boolean;
}

const RPS_33 = 100 / 3 / 60;

/**
 * Virtual jog wheel. Grabbing the platter (inner 78%) scratches like the
 * touch-sensitive top plate; dragging the outer ring bends pitch. Emits the
 * same control events as the hardware, so behaviour is identical.
 */
export function JogWheel({ deck, size = 190, ticksPerRevolution, color = '#00e5ff', display = false }: JogWheelProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const grab = useRef<{ mode: 'scratch' | 'bend'; angle: number; pending: number } | null>(null);

  const angleAt = (e: React.PointerEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return Math.atan2(e.clientY - (rect.top + rect.height / 2), e.clientX - (rect.left + rect.width / 2));
  };
  const radiusAt = (e: React.PointerEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return Math.hypot(e.clientX - (rect.left + rect.width / 2), e.clientY - (rect.top + rect.height / 2)) / (rect.width / 2);
  };
  const send = (control: 'jogTouch' | 'jogScratch' | 'jogBend', value: number) =>
    dispatchControl({ control, deck, value, source: 'ui', time: performance.now() });

  useAnimationFrame(() => {
    // Hand movement is sent once per frame — including zero when the hand holds still,
    // so the platter stops under a resting hand like vinyl.
    const g = grab.current;
    if (g) {
      if (g.mode === 'scratch') send('jogScratch', g.pending);
      else if (g.pending !== 0) send('jogBend', g.pending / 4);
      g.pending = 0;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas);
    if (!ctx) return;
    const engine = AudioEngine.get();
    const w = canvas.clientWidth;
    const c = w / 2;
    ctx.clearRect(0, 0, w, w);
    const d = engine.ready ? engine.deck(deck) : null;
    const snap = d?.snapshot;
    const position = d?.getPosition() ?? 0;

    // Outer ring
    ctx.beginPath();
    ctx.arc(c, c, c - 3, 0, Math.PI * 2);
    ctx.fillStyle = '#10121a';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#2a2e40';
    ctx.stroke();
    // Knurled edge
    for (let i = 0; i < 90; i++) {
      const a = (i / 90) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(c + Math.cos(a) * (c - 6), c + Math.sin(a) * (c - 6));
      ctx.lineTo(c + Math.cos(a) * (c - 12), c + Math.sin(a) * (c - 12));
      ctx.strokeStyle = '#232637';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    // Platter
    const platterR = c * 0.78;
    ctx.beginPath();
    ctx.arc(c, c, platterR, 0, Math.PI * 2);
    const gradient = ctx.createRadialGradient(c, c * 0.8, 4, c, c, platterR);
    gradient.addColorStop(0, '#2a2e40');
    gradient.addColorStop(1, '#14161f');
    ctx.fillStyle = gradient;
    ctx.fill();

    // Track progress ring
    if (snap?.loaded && snap.duration > 0) {
      ctx.beginPath();
      ctx.arc(c, c, c - 15, -Math.PI / 2, -Math.PI / 2 + (position / snap.duration) * Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    // Rotating position marker (33⅓ RPM)
    const markerAngle = position * RPS_33 * Math.PI * 2 - Math.PI / 2;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(markerAngle) * platterR * 0.35, c + Math.sin(markerAngle) * platterR * 0.35);
    ctx.lineTo(c + Math.cos(markerAngle) * platterR * 0.95, c + Math.sin(markerAngle) * platterR * 0.95);
    ctx.strokeStyle = snap?.playing ? color : '#e6e8f0';
    ctx.lineWidth = 3;
    ctx.stroke();

    if (display) {
      // FLX10-style on-jog display: progress ring with hot cues, BPM, time, key, state flags.
      const dispR = platterR * 0.6;
      ctx.beginPath();
      ctx.arc(c, c, dispR, 0, Math.PI * 2);
      ctx.fillStyle = '#05060a';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#1c2a33';
      ctx.stroke();
      const ringR = dispR - 5;
      ctx.beginPath();
      ctx.arc(c, c, ringR, 0, Math.PI * 2);
      ctx.strokeStyle = '#141a24';
      ctx.lineWidth = 4;
      ctx.stroke();
      if (snap?.loaded && snap.duration > 0) {
        const angleOf = (t: number) => -Math.PI / 2 + (t / snap.duration) * Math.PI * 2;
        const warn = snap.playing && snap.duration - position < 30;
        ctx.beginPath();
        ctx.arc(c, c, ringR, -Math.PI / 2, angleOf(position));
        ctx.strokeStyle = warn ? '#ff3b5c' : color;
        ctx.stroke();
        snap.hotCues.forEach((cue) => {
          if (!cue) return;
          const a = angleOf(cue.position);
          ctx.beginPath();
          ctx.arc(c, c, ringR, a - 0.03, a + 0.03);
          ctx.strokeStyle = cue.color;
          ctx.lineWidth = 7;
          ctx.stroke();
        });
        if (snap.loop?.active) {
          ctx.beginPath();
          ctx.arc(c, c, ringR - 6, angleOf(snap.loop.start), angleOf(snap.loop.end));
          ctx.strokeStyle = '#a6ff3b';
          ctx.lineWidth = 3;
          ctx.stroke();
        }
      }
      ctx.textAlign = 'center';
      ctx.fillStyle = color;
      ctx.font = `600 ${Math.round(dispR * 0.15)}px ui-monospace, monospace`;
      ctx.fillText(`DECK ${deck + 1}`, c, c - dispR * 0.48);
      ctx.fillStyle = '#d7fbff';
      ctx.font = `600 ${Math.round(dispR * 0.32)}px ui-monospace, monospace`;
      ctx.fillText(snap?.loaded ? (snap.bpm * snap.rate).toFixed(1) : '--.-', c, c + dispR * 0.02);
      ctx.font = `${Math.round(dispR * 0.15)}px ui-monospace, monospace`;
      ctx.fillStyle = '#7c8199';
      ctx.fillText(snap?.loaded ? `-${formatTime(snap.duration - position)}` : 'NO TRACK', c, c + dispR * 0.28);
      const flags: [string, string][] = [];
      if (snap?.isMaster) flags.push(['MASTER', '#ffb020']);
      if (snap?.synced) flags.push(['SYNC', '#00e5ff']);
      if (snap?.keyLock) flags.push(['KEY', '#ff2bd6']);
      if (snap?.slip) flags.push(['SLIP', '#e6e8f0']);
      ctx.font = `600 ${Math.round(dispR * 0.11)}px ui-monospace, monospace`;
      flags.forEach(([label, fg], i) => {
        ctx.fillStyle = fg;
        ctx.fillText(label, c + (i - (flags.length - 1) / 2) * dispR * 0.42, c + dispR * 0.52);
      });
      // Beat-in-bar segments
      if (snap?.loaded && snap.bpm > 0) {
        const beat = d!.beatAt(position);
        const phase = ((Math.floor(beat) % 4) + 4) % 4;
        for (let i = 0; i < 4; i++) {
          ctx.fillStyle = phase === i ? (i === 0 ? '#ff3b5c' : color) : '#1f2433';
          ctx.fillRect(c - dispR * 0.36 + i * dispR * 0.19, c - dispR * 0.4, dispR * 0.15, dispR * 0.06);
        }
      }
      ctx.textAlign = 'start';
    }
  });

  return (
    <canvas
      ref={canvasRef}
      style={{ width: size, height: size }}
      className="touch-none cursor-grab active:cursor-grabbing"
      onPointerDown={(e) => {
        capturePointer(e);
        const mode = radiusAt(e) < 0.78 ? 'scratch' : 'bend';
        grab.current = { mode, angle: angleAt(e), pending: 0 };
        if (mode === 'scratch') send('jogTouch', 1);
      }}
      onPointerMove={(e) => {
        if (!grab.current) return;
        const angle = angleAt(e);
        let delta = angle - grab.current.angle;
        if (delta > Math.PI) delta -= Math.PI * 2;
        if (delta < -Math.PI) delta += Math.PI * 2;
        grab.current.angle = angle;
        grab.current.pending += (delta / (Math.PI * 2)) * ticksPerRevolution;
      }}
      onPointerUp={() => {
        if (grab.current?.mode === 'scratch') send('jogTouch', 0);
        grab.current = null;
      }}
      onPointerCancel={() => {
        if (grab.current?.mode === 'scratch') send('jogTouch', 0);
        grab.current = null;
      }}
    />
  );
}
