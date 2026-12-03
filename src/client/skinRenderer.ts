import { PaletteColor, SkinId } from '../shared/protocol';

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.closePath();
}

export function drawPlayerSkin(
  ctx: CanvasRenderingContext2D,
  skin: SkinId,
  color: PaletteColor,
  timeSec: number,
  scale = 1
): void {
  ctx.save();
  if (scale !== 1) ctx.scale(scale, scale);

  // Soft ambient drop shadow beneath glider
  ctx.save();
  ctx.translate(0, 4.5);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
  if (skin === 'origami' || skin === 'striker') {
    ctx.beginPath();
    ctx.moveTo(16, 0);
    ctx.lineTo(-12, -13);
    ctx.lineTo(-7, 0);
    ctx.lineTo(-12, 13);
    ctx.closePath();
    ctx.fill();
  } else if (skin === 'vortex' || skin === 'pulse') {
    ctx.beginPath();
    ctx.arc(0, 0, 14.5, 0, Math.PI * 2);
    ctx.fill();
  } else if (skin === 'prism') {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i;
      const px = Math.cos(a) * 15;
      const py = Math.sin(a) * 15;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  } else {
    roundedRectPath(ctx, -14.5, -14.5, 29, 29, 8.5);
    ctx.fill();
  }
  ctx.restore();

  switch (skin) {
    case 'origami': {
      // Crisp folded delta glider
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(17, 0);
      ctx.lineTo(-13, -14);
      ctx.lineTo(-7, 0);
      ctx.lineTo(-13, 14);
      ctx.closePath();
      ctx.fill();

      // Upper lit wing
      ctx.fillStyle = color.fill;
      ctx.beginPath();
      ctx.moveTo(14, 0);
      ctx.lineTo(-10.5, -11);
      ctx.lineTo(-5, 0);
      ctx.closePath();
      ctx.fill();

      // Lower shaded wing
      ctx.fillStyle = color.shadow;
      ctx.beginPath();
      ctx.moveTo(14, 0);
      ctx.lineTo(-5, 0);
      ctx.lineTo(-10.5, 11);
      ctx.closePath();
      ctx.fill();

      // Crisp spine crease
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-5, 0);
      ctx.lineTo(13, 0);
      ctx.stroke();
      break;
    }

    case 'vortex': {
      // Circular turbine puck
      ctx.fillStyle = color.shadow;
      ctx.beginPath();
      ctx.arc(0, 0, 14.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(0, 0, 13.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = color.fill;
      ctx.beginPath();
      ctx.arc(0, 0, 11, 0, Math.PI * 2);
      ctx.fill();

      // Spinning turbine blades
      ctx.save();
      ctx.rotate(timeSec * 4.2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      for (let i = 0; i < 3; i++) {
        ctx.rotate((Math.PI * 2) / 3);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(6, -5, 9.5, -1);
        ctx.quadraticCurveTo(5, 2.5, 0, 0);
        ctx.fill();
      }
      ctx.restore();

      // Center cap
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(0, 0, 3, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'prism': {
      // Hexagonal faceted crystal
      const drawHex = (r: number) => {
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i;
          const px = Math.cos(a) * r;
          const py = Math.sin(a) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      };

      ctx.fillStyle = color.shadow;
      drawHex(15);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      drawHex(14);
      ctx.fill();

      ctx.fillStyle = color.fill;
      drawHex(11.5);
      ctx.fill();

      // Facet highlight
      ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
      ctx.beginPath();
      ctx.moveTo(11.5, 0);
      ctx.lineTo(5.75, -10);
      ctx.lineTo(-5.75, -10);
      ctx.lineTo(0, 0);
      ctx.closePath();
      ctx.fill();

      // Inner core diamond
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(5.5, 0);
      ctx.lineTo(0, -4.5);
      ctx.lineTo(-4, 0);
      ctx.lineTo(0, 4.5);
      ctx.closePath();
      ctx.fill();
      break;
    }

    case 'striker': {
      // Aerodynamic twin-stripe hull
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(16.5, 0);
      ctx.lineTo(2, -13);
      ctx.lineTo(-13, -11);
      ctx.lineTo(-9, 0);
      ctx.lineTo(-13, 11);
      ctx.lineTo(2, 13);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = color.fill;
      ctx.beginPath();
      ctx.moveTo(13.5, 0);
      ctx.lineTo(1.5, -10.5);
      ctx.lineTo(-10.5, -8.5);
      ctx.lineTo(-7, 0);
      ctx.lineTo(-10.5, 8.5);
      ctx.lineTo(1.5, 10.5);
      ctx.closePath();
      ctx.fill();

      // Twin racing stripes
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-6, -3);
      ctx.lineTo(7, -1.5);
      ctx.moveTo(-6, 3);
      ctx.lineTo(7, 1.5);
      ctx.stroke();
      break;
    }

    case 'royal': {
      // Architectural gold-trimmed squircle emblem
      ctx.fillStyle = color.shadow;
      roundedRectPath(ctx, -14.5, -14.5, 29, 29, 8.5);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      roundedRectPath(ctx, -13.5, -13.5, 27, 27, 7.5);
      ctx.fill();

      ctx.fillStyle = color.fill;
      roundedRectPath(ctx, -11, -11, 22, 22, 6);
      ctx.fill();

      // Inner gilded frame
      ctx.strokeStyle = '#FCD34D';
      ctx.lineWidth = 1.8;
      roundedRectPath(ctx, -7.5, -7.5, 15, 15, 3.5);
      ctx.stroke();

      // Forward apex dot
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(3, 0, 2.6, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'pulse': {
      // Precision circular target ring
      ctx.fillStyle = color.shadow;
      ctx.beginPath();
      ctx.arc(0, 0, 14.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(0, 0, 13.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = color.fill;
      ctx.beginPath();
      ctx.arc(0, 0, 11, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(0, 0, 6.2, 0, Math.PI * 2);
      ctx.stroke();

      // Forward pointer notch
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.moveTo(11, 0);
      ctx.lineTo(5, -3);
      ctx.lineTo(5, 3);
      ctx.closePath();
      ctx.fill();
      break;
    }

    case 'star': {
      // Four-point compass emblem inside rounded square
      ctx.fillStyle = color.shadow;
      roundedRectPath(ctx, -14.5, -14.5, 29, 29, 8.5);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      roundedRectPath(ctx, -13.5, -13.5, 27, 27, 7.5);
      ctx.fill();

      ctx.fillStyle = color.fill;
      roundedRectPath(ctx, -11, -11, 22, 22, 6);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
      ctx.beginPath();
      ctx.moveTo(8.5, 0);
      ctx.lineTo(2.5, -2.5);
      ctx.lineTo(0, -8.5);
      ctx.lineTo(-2.5, -2.5);
      ctx.lineTo(-8.5, 0);
      ctx.lineTo(-2.5, 2.5);
      ctx.lineTo(0, 8.5);
      ctx.lineTo(2.5, 2.5);
      ctx.closePath();
      ctx.fill();
      break;
    }

    case 'classic':
    default: {
      // Sleek rounded paper squircle
      ctx.fillStyle = color.shadow;
      roundedRectPath(ctx, -14.5, -14.5, 29, 29, 8.5);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      roundedRectPath(ctx, -13.5, -13.5, 27, 27, 7.5);
      ctx.fill();

      ctx.fillStyle = color.fill;
      roundedRectPath(ctx, -11, -11, 22, 22, 6);
      ctx.fill();

      // Forward directional chevron
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.beginPath();
      ctx.moveTo(6.5, 0);
      ctx.lineTo(-3, -5.2);
      ctx.lineTo(-0.8, 0);
      ctx.lineTo(-3, 5.2);
      ctx.closePath();
      ctx.fill();
      break;
    }
  }

  ctx.restore();
}
