import { useRef } from 'react';
import type { MeterTap } from '@/engine/MeterTap';
import { fitCanvas, useAnimationFrame } from '@/lib/useAnimationFrame';

interface LevelMeterProps {
  meter: MeterTap | null | undefined;
  height?: number;
  width?: number;
  /** Segmented LED style like the controller's channel level indicators. */
  segments?: number;
}

const MIN_DB = -48;

/** Stereo peak meter with hold and clip indicator, drawn on a canvas each frame. */
export function LevelMeter({ meter, height = 120, width = 14, segments = 15 }: LevelMeterProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useAnimationFrame(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas);
    if (!ctx) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    ctx.clearRect(0, 0, w, h);
    const level = meter?.read();
    const barW = (w - 2) / 2;
    const segH = h / segments;
    for (let ch = 0; ch < 2; ch++) {
      const db = level?.db[ch] ?? -120;
      const hold = level?.holdDb[ch] ?? -120;
      const fill = Math.max(0, Math.min(1, (db - MIN_DB) / -MIN_DB));
      const holdT = Math.max(0, Math.min(1, (hold - MIN_DB) / -MIN_DB));
      const lit = Math.round(fill * segments);
      for (let s = 0; s < segments; s++) {
        const t = s / segments;
        const color = t > 0.88 ? '#ff3b5c' : t > 0.7 ? '#ffb020' : '#00e5ff';
        ctx.fillStyle = s < lit ? color : '#1a1d29';
        ctx.fillRect(ch * (barW + 2), h - (s + 1) * segH + 1, barW, segH - 2);
      }
      if (holdT > 0) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(ch * (barW + 2), h - Math.round(holdT * segments) * segH + 1, barW, 2);
      }
    }
    if (level?.clip) {
      ctx.fillStyle = '#ff3b5c';
      ctx.fillRect(0, 0, w, 3);
    }
  });
  return <canvas ref={canvasRef} style={{ width, height }} className="block" />;
}
