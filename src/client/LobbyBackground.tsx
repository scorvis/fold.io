import React, { useEffect, useRef } from 'react';
import { CURATED_PALETTE } from '../shared/protocol';

interface DriftRibbon {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  vAngle: number;
  fill: string;
  trail: string;
  history: { x: number; y: number }[];
}

export const LobbyBackground: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const ribbons: DriftRibbon[] = CURATED_PALETTE.slice(0, 5).map((c, idx) => ({
      x: 160 + idx * 240,
      y: 120 + (idx % 2) * 320,
      vx: Math.cos(idx * 1.2) * 55,
      vy: Math.sin(idx * 1.2) * 55,
      angle: idx * 1.2,
      vAngle: (idx % 2 === 0 ? 1 : -1) * 0.35,
      fill: c.fill,
      trail: c.trail,
      history: [],
    }));

    let w = window.innerWidth;
    let h = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      w = window.innerWidth;
      h = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    };
    resize();
    window.addEventListener('resize', resize);

    let rafId = 0;
    let last = performance.now();
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const render = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#F4F6F9';
      ctx.fillRect(0, 0, w, h);

      // Architectural subtle grid
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      const step = 48;
      ctx.beginPath();
      for (let gx = 0; gx <= w; gx += step) {
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, h);
      }
      for (let gy = 0; gy <= h; gy += step) {
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
      }
      ctx.stroke();

      if (!reduceMotion) {
        for (const r of ribbons) {
          r.angle += r.vAngle * dt;
          r.x += Math.cos(r.angle) * 65 * dt;
          r.y += Math.sin(r.angle) * 65 * dt;

          if (r.x < -60) r.x = w + 60;
          if (r.x > w + 60) r.x = -60;
          if (r.y < -60) r.y = h + 60;
          if (r.y > h + 60) r.y = -60;

          const lastPt = r.history[r.history.length - 1];
          if (
            !lastPt ||
            Math.hypot(r.x - lastPt.x, r.y - lastPt.y) > 80
          ) {
            r.history.push({ x: r.x, y: r.y });
          } else {
            r.history.push({ x: r.x, y: r.y });
          }
          if (r.history.length > 36) r.history.shift();

          if (r.history.length > 2) {
            ctx.save();
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.strokeStyle = r.trail;
            ctx.globalAlpha = 0.35;
            ctx.lineWidth = 14;
            ctx.beginPath();
            ctx.moveTo(r.history[0].x, r.history[0].y);
            for (let i = 1; i < r.history.length; i++) {
              const prev = r.history[i - 1];
              const cur = r.history[i];
              if (Math.hypot(cur.x - prev.x, cur.y - prev.y) > 100) {
                ctx.moveTo(cur.x, cur.y);
              } else {
                ctx.lineTo(cur.x, cur.y);
              }
            }
            ctx.stroke();
            ctx.restore();
          }

          ctx.save();
          ctx.translate(r.x, r.y);
          ctx.rotate(r.angle);
          ctx.globalAlpha = 0.72;
          ctx.fillStyle = r.fill;
          ctx.beginPath();
          ctx.roundRect(-10, -10, 20, 20, 6);
          ctx.fill();
          ctx.restore();
        }
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none fixed inset-0 h-full w-full"
      aria-hidden="true"
    />
  );
};
