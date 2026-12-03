import React, { useEffect, useRef } from 'react';
import { PaletteColor, SkinId } from '../shared/protocol';
import { drawPlayerSkin } from './skinRenderer';

interface SkinPreviewProps {
  skin: SkinId;
  color: PaletteColor;
  size?: number;
  animate?: boolean;
}

export const SkinPreview: React.FC<SkinPreviewProps> = ({
  skin,
  color,
  size = 40,
  animate = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * dpr;
    canvas.height = size * dpr;

    let rafId = 0;
    const draw = (now: number) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);
      ctx.save();
      ctx.translate(size / 2, size / 2 - 1);
      ctx.rotate(-0.35);
      drawPlayerSkin(ctx, skin, color, now / 1000, size / 42);
      ctx.restore();
      if (animate) {
        rafId = requestAnimationFrame(draw);
      }
    };

    if (animate) {
      rafId = requestAnimationFrame(draw);
    } else {
      draw(0);
    }

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [animate, color, size, skin]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: size, height: size }}
      className="block shrink-0"
      aria-hidden="true"
    />
  );
};
