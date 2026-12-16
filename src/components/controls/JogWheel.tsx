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
  const grab = useRef<{ mode: 'scratch' | 'bend'; angle: number } | null>(null);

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
      // On-jog display
      const dispR = platterR * 0.55;
      ctx.beginPath();
      ctx.arc(c, c, dispR, 0, Math.PI * 2);
      ctx.fillStyle = '#05060a';
      ctx.fill();
      ctx.strokeStyle = '#1c2a33';
      ctx.stroke();
      ctx.fillStyle = '#d7fbff';
      ctx.textAlign = 'center';
      ctx.font = `600 ${Math.round(dispR * 0.34)}px ui-monospace, monospace`;
      ctx.fillText(snap?.loaded ? (snap.bpm * snap.rate).toFixed(1) : '--.-', c, c - dispR * 0.05);
      ctx.font = `${Math.round(dispR * 0.2)}px ui-monospace, monospace`;
      ctx.fillStyle = '#7c8199';
      ctx.fillText(snap?.loaded ? `-${formatTime(snap.duration - position)}` : 'NO TRACK', c, c + dispR * 0.32);
      ctx.fillStyle = color;
      ctx.font = `600 ${Math.round(dispR * 0.17)}px ui-monospace, monospace`;
      ctx.fillText(`DECK ${deck + 1}`, c, c - dispR * 0.5);
      if (snap?.isMaster) {
        ctx.fillStyle = '#ffb020';
        ctx.fillText('MASTER', c, c + dispR * 0.62);
      }
      // Beat phase ring
      if (snap?.loaded && snap.bpm > 0) {
        const beat = d!.beatAt(position);
        const phase = ((beat % 4) + 4) % 4;
        for (let i = 0; i < 4; i++) {
          ctx.beginPath();
          ctx.arc(c, c, dispR - 4, -Math.PI / 2 + (i * Math.PI) / 2 + 0.08, -Math.PI / 2 + ((i + 1) * Math.PI) / 2 - 0.08);
          ctx.strokeStyle = Math.floor(phase) === i ? color : '#1f2433';
          ctx.lineWidth = 3;
          ctx.stroke();
        }
      }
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
        grab.current = { mode, angle: angleAt(e) };
        if (mode === 'scratch') send('jogTouch', 1);
      }}
      onPointerMove={(e) => {
        if (!grab.current) return;
        const angle = angleAt(e);
        let delta = angle - grab.current.angle;
        if (delta > Math.PI) delta -= Math.PI * 2;
        if (delta < -Math.PI) delta += Math.PI * 2;
        grab.current.angle = angle;
        const ticks = (delta / (Math.PI * 2)) * ticksPerRevolution;
        if (grab.current.mode === 'scratch') send('jogScratch', ticks);
        else send('jogBend', ticks / 4);
      }}
      onPointerUp={() => {
        if (grab.current?.mode === 'scratch') send('jogTouch', 0);
        grab.current = null;
      }}
    />
  );
}
