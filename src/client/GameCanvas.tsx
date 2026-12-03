import React, { useEffect, useRef } from 'react';
import {
  BOT_SPEED,
  CELL_SIZE,
  CaptureEvent,
  GRID_SIZE,
  PLAYER_RADIUS,
  PLAYER_SPEED,
  PaletteColor,
  PlayerInitState,
  PlayerTickState,
  SkinId,
  TURN_SPEED,
  WORLD_SIZE,
} from '../shared/protocol';
import { drawPlayerSkin } from './skinRenderer';

const TILE_PX = 12; // 240 * 12 = 2880px smooth offscreen territory surface
const SHADOW_PX = 6; // 3D extruded paper thickness
const AMBIENT_SCALE = 0.5; // 1440x1440 soft ambient shadow layer

export interface ClientPlayer {
  id: string;
  slot: number;
  name: string;
  color: PaletteColor;
  skin: SkinId;
  isBot: boolean;
  renderX: number;
  renderY: number;
  renderAngle: number;
  serverX: number;
  serverY: number;
  serverAngle: number;
  serverRecvAt: number;
  alive: boolean;
  kills: number;
  territoryCount: number;
  trail: number[];
  trailRev: number;
  localTrail: number[];
  wasOutside: boolean;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
  rot: number;
  vRot: number;
}

interface FloatingText {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
}

export interface GameWorldHandle {
  initBoard: (
    grid: Uint8Array,
    players: PlayerInitState[],
    localPlayerId: string
  ) => void;
  applyTickState: (players: PlayerTickState[], leaderId: string | null) => void;
  applyGridDelta: (
    runs: number[],
    captures: CaptureEvent[],
    localPlayerId: string
  ) => void;
  spawnEliminationBurst: (x: number, y: number, victimId: string) => void;
  resetBoard: (grid: Uint8Array) => void;
  addPlayer: (player: PlayerInitState) => void;
  removePlayer: (playerId: string, slot: number) => void;
}

interface GameCanvasProps {
  worldRef: React.MutableRefObject<GameWorldHandle | null>;
  minimapCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  localPlayerId: string | null;
  onSteer: (angle: number) => void;
  onLocalCapture?: (cellsGained: number) => void;
}

function hexToRgb(hex: string): [number, number, number] {
  if (hex.startsWith('#') && hex.length === 7) {
    return [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
    ];
  }
  return [100, 116, 139];
}

function appendMarchingSubpath(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  T: number,
  mask: number
): void {
  const h = T * 0.5;
  const o = 0.35; // overlap internal shared edges to prevent anti-aliasing hairline seams
  switch (mask) {
    case 15:
      ctx.rect(px - o, py - o, T + o * 2, T + o * 2);
      return;
    case 8: // TL
      ctx.moveTo(px - o, py - o);
      ctx.lineTo(px + h, py - o);
      ctx.quadraticCurveTo(px + h, py + h, px - o, py + h);
      ctx.closePath();
      return;
    case 4: // TR
      ctx.moveTo(px + T + o, py - o);
      ctx.lineTo(px + T + o, py + h);
      ctx.quadraticCurveTo(px + h, py + h, px + h, py - o);
      ctx.closePath();
      return;
    case 2: // BR
      ctx.moveTo(px + T + o, py + T + o);
      ctx.lineTo(px + h, py + T + o);
      ctx.quadraticCurveTo(px + h, py + h, px + T + o, py + h);
      ctx.closePath();
      return;
    case 1: // BL
      ctx.moveTo(px - o, py + T + o);
      ctx.lineTo(px - o, py + h);
      ctx.quadraticCurveTo(px + h, py + h, px + h, py + T + o);
      ctx.closePath();
      return;
    case 12: // Top
      ctx.rect(px - o, py - o, T + o * 2, h + o);
      return;
    case 6: // Right
      ctx.rect(px + h, py - o, h + o, T + o * 2);
      return;
    case 3: // Bottom
      ctx.rect(px - o, py + h, T + o * 2, h + o);
      return;
    case 9: // Left
      ctx.rect(px - o, py - o, h + o, T + o * 2);
      return;
    case 7: // TL empty (concave)
      ctx.moveTo(px + h, py - o);
      ctx.lineTo(px + T + o, py - o);
      ctx.lineTo(px + T + o, py + T + o);
      ctx.lineTo(px - o, py + T + o);
      ctx.lineTo(px - o, py + h);
      ctx.quadraticCurveTo(px + h * 0.65, py + h * 0.65, px + h, py - o);
      ctx.closePath();
      return;
    case 11: // TR empty (concave)
      ctx.moveTo(px - o, py - o);
      ctx.lineTo(px + h, py - o);
      ctx.quadraticCurveTo(px + T - h * 0.65, py + h * 0.65, px + T + o, py + h);
      ctx.lineTo(px + T + o, py + T + o);
      ctx.lineTo(px - o, py + T + o);
      ctx.closePath();
      return;
    case 13: // BR empty (concave)
      ctx.moveTo(px - o, py - o);
      ctx.lineTo(px + T + o, py - o);
      ctx.lineTo(px + T + o, py + h);
      ctx.quadraticCurveTo(px + T - h * 0.65, py + T - h * 0.65, px + h, py + T + o);
      ctx.lineTo(px - o, py + T + o);
      ctx.closePath();
      return;
    case 14: // BL empty (concave)
      ctx.moveTo(px - o, py - o);
      ctx.lineTo(px + T + o, py - o);
      ctx.lineTo(px + T + o, py + T + o);
      ctx.lineTo(px + h, py + T + o);
      ctx.quadraticCurveTo(px + h * 0.65, py + T - h * 0.65, px - o, py + h);
      ctx.closePath();
      return;
    case 10: // TL + BR saddle
      ctx.moveTo(px - o, py - o);
      ctx.lineTo(px + h, py - o);
      ctx.lineTo(px + T + o, py + h);
      ctx.lineTo(px + T + o, py + T + o);
      ctx.lineTo(px + h, py + T + o);
      ctx.lineTo(px - o, py + h);
      ctx.closePath();
      return;
    case 5: // TR + BL saddle
      ctx.moveTo(px + h, py - o);
      ctx.lineTo(px + T + o, py - o);
      ctx.lineTo(px + T + o, py + h);
      ctx.lineTo(px + h, py + T + o);
      ctx.lineTo(px - o, py + T + o);
      ctx.lineTo(px - o, py + h);
      ctx.closePath();
      return;
  }
}

function appendTopBevelSubpath(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  T: number,
  mask: number
): void {
  const h = T * 0.5;
  switch (mask) {
    case 3:
      ctx.moveTo(px, py + h + 0.8);
      ctx.lineTo(px + T, py + h + 0.8);
      return;
    case 1:
      ctx.moveTo(px, py + h + 0.8);
      ctx.quadraticCurveTo(px + h, py + h + 0.8, px + h, py + T);
      return;
    case 2:
      ctx.moveTo(px + h, py + T);
      ctx.quadraticCurveTo(px + h, py + h + 0.8, px + T, py + h + 0.8);
      return;
    case 7:
      ctx.moveTo(px, py + h + 0.8);
      ctx.quadraticCurveTo(px + h * 0.65, py + h * 0.65 + 0.8, px + h, py + 0.8);
      return;
    case 11:
      ctx.moveTo(px + h, py + 0.8);
      ctx.quadraticCurveTo(px + T - h * 0.65, py + h * 0.65 + 0.8, px + T, py + h + 0.8);
      return;
  }
}

export const GameCanvas: React.FC<GameCanvasProps> = ({
  worldRef,
  minimapCanvasRef,
  localPlayerId,
  onSteer,
  onLocalCapture,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onSteerRef = useRef(onSteer);
  const onLocalCaptureRef = useRef(onLocalCapture);
  const localPlayerIdRef = useRef(localPlayerId);
  onSteerRef.current = onSteer;
  onLocalCaptureRef.current = onLocalCapture;
  localPlayerIdRef.current = localPlayerId;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    // Offscreen territory canvas (smooth Marching-Squares contours + 3D paper depth)
    const territoryCanvas = document.createElement('canvas');
    territoryCanvas.width = GRID_SIZE * TILE_PX;
    territoryCanvas.height = GRID_SIZE * TILE_PX + SHADOW_PX;
    const tCtx = territoryCanvas.getContext('2d')!;

    // Half-res soft ambient shadow layer (updated only on dirty box diffs, blitted in 1 drawImage)
    const shadowCanvas = document.createElement('canvas');
    shadowCanvas.width = Math.ceil(territoryCanvas.width * AMBIENT_SCALE);
    shadowCanvas.height = Math.ceil((territoryCanvas.height + 16) * AMBIENT_SCALE);
    const sCtx = shadowCanvas.getContext('2d')!;

    // Offscreen minimap buffer (240x240 raw pixels)
    const miniBuffer = document.createElement('canvas');
    miniBuffer.width = GRID_SIZE;
    miniBuffer.height = GRID_SIZE;
    const miniBufCtx = miniBuffer.getContext('2d')!;
    const miniImageData = miniBufCtx.createImageData(GRID_SIZE, GRID_SIZE);

    const grid = new Uint8Array(GRID_SIZE * GRID_SIZE);
    const players = new Map<string, ClientPlayer>();
    const slotColorMap = new Map<number, PaletteColor>();
    const slotRgbMap = new Map<number, [number, number, number]>();

    let myId: string | null = localPlayerIdRef.current;
    let currentLeaderId: string | null = null;
    let camX = WORLD_SIZE / 2;
    let camY = WORLD_SIZE / 2;
    let baseZoom = 1;
    let zoomImpulse = 0;

    const particles: Particle[] = [];
    const floatingTexts: FloatingText[] = [];

    // Keyboard & Pointer steering state
    const pressedKeys = new Set<string>();
    let lastSentAngle = 0;
    let lastSteerTime = 0;
    let localDesiredAngle: number | null = null;
    let touchAnchor: { x: number; y: number } | null = null;
    let touchCurrent: { x: number; y: number } | null = null;

    const emitSteer = (angle: number) => {
      localDesiredAngle = angle;
      const now = performance.now();
      const diff = Math.abs(
        Math.atan2(Math.sin(angle - lastSentAngle), Math.cos(angle - lastSentAngle))
      );
      if (diff > 0.015 || now - lastSteerTime > 33) {
        lastSentAngle = angle;
        lastSteerTime = now;
        onSteerRef.current(angle);
      }
    };

    const registerPlayerColor = (slot: number, color: PaletteColor) => {
      slotColorMap.set(slot, color);
      slotRgbMap.set(slot, hexToRgb(color.fill));
    };

    const sampleCell = (cx: number, cy: number): number => {
      if (cx < 0 || cy < 0 || cx >= GRID_SIZE || cy >= GRID_SIZE) return 0;
      return grid[cy * GRID_SIZE + cx];
    };

    const redrawTerritoryBox = (minX: number, minY: number, maxX: number, maxY: number) => {
      const vx0 = Math.max(0, minX);
      const vy0 = Math.max(0, minY);
      const vx1 = Math.min(GRID_SIZE, maxX + 1);
      const vy1 = Math.min(GRID_SIZE, maxY + 1);

      const px0 = Math.max(0, Math.floor((vx0 - 0.5) * TILE_PX));
      const py0 = Math.max(0, Math.floor((vy0 - 0.5) * TILE_PX));
      const px1 = Math.min(territoryCanvas.width, Math.ceil((vx1 + 0.5) * TILE_PX));
      const py1 = Math.min(territoryCanvas.height, Math.ceil((vy1 + 0.5) * TILE_PX + SHADOW_PX));
      const pw = px1 - px0;
      const ph = py1 - py0;
      if (pw <= 0 || ph <= 0) return;

      tCtx.save();
      tCtx.beginPath();
      tCtx.rect(px0, py0, pw, ph);
      tCtx.clip();
      tCtx.clearRect(px0, py0, pw, ph);

      // Collect unique active slots inside the padded box so each slot renders in ONE atomic fill()
      const activeSlots: number[] = [];
      const extraVy = Math.ceil(SHADOW_PX / TILE_PX);
      const ledgeVyStart = Math.max(0, vy0 - extraVy);
      const topVyEnd = Math.min(GRID_SIZE, vy1 + extraVy);
      for (let vy = ledgeVyStart; vy <= topVyEnd; vy++) {
        for (let vx = vx0; vx <= vx1; vx++) {
          const tl = sampleCell(vx - 1, vy - 1);
          const tr = sampleCell(vx, vy - 1);
          const br = sampleCell(vx, vy);
          const bl = sampleCell(vx - 1, vy);
          if (tl > 0 && !activeSlots.includes(tl)) activeSlots.push(tl);
          if (tr > 0 && !activeSlots.includes(tr)) activeSlots.push(tr);
          if (br > 0 && !activeSlots.includes(br)) activeSlots.push(br);
          if (bl > 0 && !activeSlots.includes(bl)) activeSlots.push(bl);
        }
      }

      // Pass 1: 3D Extruded Paper Thickness Ledge (+SHADOW_PX downward) in ONE atomic fill per slot
      for (let sIdx = 0; sIdx < activeSlots.length; sIdx++) {
        const slot = activeSlots[sIdx];
        const color = slotColorMap.get(slot);
        if (!color) continue;

        tCtx.beginPath();
        for (let vy = ledgeVyStart; vy <= topVyEnd; vy++) {
          const py = (vy - 0.5) * TILE_PX + SHADOW_PX;
          for (let vx = vx0; vx <= vx1; vx++) {
            const tl = sampleCell(vx - 1, vy - 1) === slot ? 8 : 0;
            const tr = sampleCell(vx, vy - 1) === slot ? 4 : 0;
            const br = sampleCell(vx, vy) === slot ? 2 : 0;
            const bl = sampleCell(vx - 1, vy) === slot ? 1 : 0;
            const mask = tl | tr | br | bl;
            if (mask === 0) continue;
            if (mask === 15) {
              const bBr = sampleCell(vx, vy + 1);
              const bBl = sampleCell(vx - 1, vy + 1);
              if (bBr === slot && bBl === slot) continue;
            }
            appendMarchingSubpath(tCtx, (vx - 0.5) * TILE_PX, py, TILE_PX, mask);
          }
        }
        tCtx.fillStyle = color.shadow;
        tCtx.fill();
      }

      // Pass 2: Smooth Marching-Squares Satin Paper Top Face in ONE atomic fill per slot (zero seams!)
      for (let sIdx = 0; sIdx < activeSlots.length; sIdx++) {
        const slot = activeSlots[sIdx];
        const color = slotColorMap.get(slot);
        if (!color) continue;

        tCtx.beginPath();
        for (let vy = vy0; vy <= topVyEnd; vy++) {
          const py = (vy - 0.5) * TILE_PX;
          let solidRunStartVx = -1;

          for (let vx = vx0; vx <= vx1; vx++) {
            const tl = sampleCell(vx - 1, vy - 1) === slot ? 8 : 0;
            const tr = sampleCell(vx, vy - 1) === slot ? 4 : 0;
            const br = sampleCell(vx, vy) === slot ? 2 : 0;
            const bl = sampleCell(vx - 1, vy) === slot ? 1 : 0;
            const mask = tl | tr | br | bl;

            if (mask === 15) {
              if (solidRunStartVx === -1) solidRunStartVx = vx;
            } else {
              if (solidRunStartVx !== -1) {
                const runLen = vx - solidRunStartVx;
                tCtx.rect(
                  (solidRunStartVx - 0.5) * TILE_PX - 0.35,
                  py - 0.35,
                  runLen * TILE_PX + 0.7,
                  TILE_PX + 0.7
                );
                solidRunStartVx = -1;
              }
              if (mask !== 0) {
                appendMarchingSubpath(tCtx, (vx - 0.5) * TILE_PX, py, TILE_PX, mask);
              }
            }
          }
          if (solidRunStartVx !== -1) {
            const runLen = vx1 + 1 - solidRunStartVx;
            tCtx.rect(
              (solidRunStartVx - 0.5) * TILE_PX - 0.35,
              py - 0.35,
              runLen * TILE_PX + 0.7,
              TILE_PX + 0.7
            );
          }
        }
        tCtx.fillStyle = color.fill;
        tCtx.fill();

        // Pass 3: Unified Crisp Top Rim Highlight for this slot
        tCtx.beginPath();
        for (let vy = vy0; vy <= topVyEnd; vy++) {
          const py = (vy - 0.5) * TILE_PX;
          for (let vx = vx0; vx <= vx1; vx++) {
            const tl = sampleCell(vx - 1, vy - 1) === slot ? 8 : 0;
            const tr = sampleCell(vx, vy - 1) === slot ? 4 : 0;
            const br = sampleCell(vx, vy) === slot ? 2 : 0;
            const bl = sampleCell(vx - 1, vy) === slot ? 1 : 0;
            const mask = tl | tr | br | bl;
            if (mask === 1 || mask === 2 || mask === 3 || mask === 7 || mask === 11) {
              appendTopBevelSubpath(tCtx, (vx - 0.5) * TILE_PX, py, TILE_PX, mask);
            }
          }
        }
        tCtx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
        tCtx.lineWidth = 1.6;
        tCtx.lineCap = 'round';
        tCtx.stroke();
      }

      tCtx.restore();

      // Pass 3: Update half-resolution unified soft ambient shadow canvas
      const pad = 16;
      const sx0 = Math.max(0, Math.floor(px0 * AMBIENT_SCALE) - pad);
      const sy0 = Math.max(0, Math.floor(py0 * AMBIENT_SCALE) - pad);
      const sx1 = Math.min(shadowCanvas.width, Math.ceil(px1 * AMBIENT_SCALE) + pad);
      const sy1 = Math.min(shadowCanvas.height, Math.ceil(py1 * AMBIENT_SCALE) + pad + 10);
      const sw = sx1 - sx0;
      const sh = sy1 - sy0;
      if (sw > 0 && sh > 0) {
        const srcX = Math.max(0, sx0 / AMBIENT_SCALE - 12);
        const srcY = Math.max(0, sy0 / AMBIENT_SCALE - 12);
        const srcR = Math.min(territoryCanvas.width, sx1 / AMBIENT_SCALE + 12);
        const srcB = Math.min(territoryCanvas.height, sy1 / AMBIENT_SCALE + 12);
        const srcW = srcR - srcX;
        const srcH = srcB - srcY;

        if (srcW > 0 && srcH > 0) {
          sCtx.save();
          sCtx.beginPath();
          sCtx.rect(sx0, sy0, sw, sh);
          sCtx.clip();
          sCtx.clearRect(sx0, sy0, sw, sh);

          sCtx.shadowColor = 'rgba(15, 23, 42, 0.22)';
          sCtx.shadowBlur = 9;
          sCtx.shadowOffsetX = 10000;
          sCtx.shadowOffsetY = 5;
          sCtx.drawImage(
            territoryCanvas,
            srcX,
            srcY,
            srcW,
            srcH,
            srcX * AMBIENT_SCALE - 10000,
            srcY * AMBIENT_SCALE,
            srcW * AMBIENT_SCALE,
            srcH * AMBIENT_SCALE
          );
          sCtx.restore();
        }
      }
    };

    const syncMinimapImageData = () => {
      const data = miniImageData.data;
      for (let i = 0; i < grid.length; i++) {
        const slot = grid[i];
        const p = i * 4;
        if (slot === 0) {
          data[p] = 248;
          data[p + 1] = 250;
          data[p + 2] = 252;
          data[p + 3] = 255;
        } else {
          const rgb = slotRgbMap.get(slot);
          if (rgb) {
            data[p] = rgb[0];
            data[p + 1] = rgb[1];
            data[p + 2] = rgb[2];
            data[p + 3] = 255;
          } else {
            data[p] = 148;
            data[p + 1] = 163;
            data[p + 2] = 184;
            data[p + 3] = 255;
          }
        }
      }
      miniBufCtx.putImageData(miniImageData, 0, 0);
    };

    const spawnBurst = (x: number, y: number, color: string, count: number) => {
      if (particles.length >= 220) return;
      for (let k = 0; k < count; k++) {
        const ang = (Math.PI * 2 * k) / count + (Math.random() - 0.5) * 0.45;
        const spd = 85 + Math.random() * 175;
        particles.push({
          x,
          y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          size: 5 + Math.random() * 6.5,
          color,
          life: 0,
          maxLife: 0.45 + Math.random() * 0.28,
          rot: Math.random() * Math.PI,
          vRot: (Math.random() - 0.5) * 9,
        });
      }
    };

    worldRef.current = {
      initBoard(initialGrid, initPlayers, playerId) {
        myId = playerId;
        grid.set(initialGrid);
        players.clear();
        slotColorMap.clear();
        slotRgbMap.clear();
        particles.length = 0;
        floatingTexts.length = 0;

        const now = performance.now();
        for (const p of initPlayers) {
          registerPlayerColor(p.slot, p.color);
          players.set(p.id, {
            id: p.id,
            slot: p.slot,
            name: p.name,
            color: p.color,
            skin: p.skin || 'classic',
            isBot: Boolean(p.isBot),
            renderX: p.x,
            renderY: p.y,
            renderAngle: p.angle,
            serverX: p.x,
            serverY: p.y,
            serverAngle: p.angle,
            serverRecvAt: now,
            alive: p.alive,
            kills: p.kills,
            territoryCount: p.territoryCount,
            trail: p.trail,
            trailRev: p.trailRev,
            localTrail: [...p.trail],
            wasOutside: p.trail.length > 0,
          });
          if (p.id === playerId) {
            camX = p.x;
            camY = p.y;
            lastSentAngle = p.angle;
            localDesiredAngle = p.angle;
          }
        }
        redrawTerritoryBox(0, 0, GRID_SIZE - 1, GRID_SIZE - 1);
        syncMinimapImageData();
      },

      addPlayer(p) {
        registerPlayerColor(p.slot, p.color);
        players.set(p.id, {
          id: p.id,
          slot: p.slot,
          name: p.name,
          color: p.color,
          skin: p.skin || 'classic',
          isBot: Boolean(p.isBot),
          renderX: p.x,
          renderY: p.y,
          renderAngle: p.angle,
          serverX: p.x,
          serverY: p.y,
          serverAngle: p.angle,
          serverRecvAt: performance.now(),
          alive: p.alive,
          kills: p.kills,
          territoryCount: p.territoryCount,
          trail: p.trail,
          trailRev: p.trailRev,
          localTrail: [],
          wasOutside: p.trail.length > 0,
        });
      },

      removePlayer(playerId, slot) {
        players.delete(playerId);
        slotColorMap.delete(slot);
        slotRgbMap.delete(slot);
      },

      spawnEliminationBurst(x, y, victimId) {
        const victim = players.get(victimId);
        const fill = victim ? victim.color.fill : '#64748B';
        spawnBurst(x, y, fill, 18);
      },

      applyTickState(tickPlayers, leaderId) {
        currentLeaderId = leaderId;
        const now = performance.now();
        for (const tp of tickPlayers) {
          const existing = players.get(tp.id);
          if (!existing) continue;

          if (!existing.alive && tp.alive) {
            existing.renderX = tp.x;
            existing.renderY = tp.y;
            existing.renderAngle = tp.angle;
            existing.localTrail = [];
            existing.wasOutside = false;
            if (tp.id === myId) {
              camX = tp.x;
              camY = tp.y;
              lastSentAngle = tp.angle;
              localDesiredAngle = tp.angle;
            }
          }

          existing.serverX = tp.x;
          existing.serverY = tp.y;
          existing.serverAngle = tp.angle;
          existing.serverRecvAt = now;
          existing.alive = tp.alive;
          existing.kills = tp.kills;
          existing.territoryCount = tp.territoryCount;
          if (tp.trail !== undefined) {
            existing.trail = tp.trail;
            existing.trailRev = tp.trailRev;
            if (tp.trail.length === 0) {
              existing.localTrail = [];
              existing.wasOutside = false;
            }
          }
        }
      },

      applyGridDelta(runs, captures, playerId) {
        myId = playerId;
        let minX = GRID_SIZE;
        let minY = GRID_SIZE;
        let maxX = -1;
        let maxY = -1;

        for (let i = 0; i < runs.length; i += 3) {
          const startIdx = runs[i];
          const count = runs[i + 1];
          const slot = runs[i + 2];
          grid.fill(slot, startIdx, startIdx + count);

          const startX = startIdx % GRID_SIZE;
          const startY = Math.floor(startIdx / GRID_SIZE);
          const endIdx = startIdx + count - 1;
          const endX = endIdx % GRID_SIZE;
          const endY = Math.floor(endIdx / GRID_SIZE);

          if (startY !== endY) {
            minX = 0;
            maxX = GRID_SIZE - 1;
          } else {
            if (startX < minX) minX = startX;
            if (endX > maxX) maxX = endX;
          }
          if (startY < minY) minY = startY;
          if (endY > maxY) maxY = endY;
        }

        if (maxX >= minX && maxY >= minY) {
          redrawTerritoryBox(minX, minY, maxX, maxY);
          syncMinimapImageData();
        }

        for (const cap of captures) {
          const color = slotColorMap.get(cap.slot);
          const fill = color ? color.fill : '#2563EB';
          const pct = ((cap.cellsGained / (GRID_SIZE * GRID_SIZE)) * 100).toFixed(1);

          if (cap.playerId === myId) {
            if (cap.cellsGained >= 120) {
              zoomImpulse = 0.032;
            }
            if (onLocalCaptureRef.current) {
              onLocalCaptureRef.current(cap.cellsGained);
            }
          }

          spawnBurst(cap.x, cap.y, fill, Math.min(14, 5 + Math.floor(cap.cellsGained / 35)));

          if (cap.cellsGained >= 20 && floatingTexts.length < 24) {
            floatingTexts.push({
              x: cap.x,
              y: cap.y - 18,
              text: `+${pct}%`,
              color: fill,
              life: 0,
              maxLife: 0.85,
            });
          }
        }
      },

      resetBoard(newGrid) {
        grid.set(newGrid);
        redrawTerritoryBox(0, 0, GRID_SIZE - 1, GRID_SIZE - 1);
        syncMinimapImageData();
      },
    };

    // Input handlers
    const updateKeyboardAngle = () => {
      let dx = 0;
      let dy = 0;
      if (pressedKeys.has('KeyW') || pressedKeys.has('ArrowUp')) dy -= 1;
      if (pressedKeys.has('KeyS') || pressedKeys.has('ArrowDown')) dy += 1;
      if (pressedKeys.has('KeyA') || pressedKeys.has('ArrowLeft')) dx -= 1;
      if (pressedKeys.has('KeyD') || pressedKeys.has('ArrowRight')) dx += 1;
      if (dx !== 0 || dy !== 0) {
        emitSteer(Math.atan2(dy, dx));
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (
        ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(
          e.code
        )
      ) {
        pressedKeys.add(e.code);
        updateKeyboardAngle();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      pressedKeys.delete(e.code);
      updateKeyboardAngle();
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const rect = canvas.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = e.clientX - cx;
      const dy = e.clientY - cy;
      if (dx * dx + dy * dy > 144) {
        emitSteer(Math.atan2(dy, dx));
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        const t = e.touches[0];
        touchAnchor = { x: t.clientX, y: t.clientY };
        touchCurrent = { x: t.clientX, y: t.clientY };
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 0 && touchAnchor) {
        e.preventDefault();
        const t = e.touches[0];
        touchCurrent = { x: t.clientX, y: t.clientY };
        const dx = t.clientX - touchAnchor.x;
        const dy = t.clientY - touchAnchor.y;
        if (dx * dx + dy * dy > 49) {
          emitSteer(Math.atan2(dy, dx));
        }
      }
    };

    const handleTouchEnd = () => {
      touchAnchor = null;
      touchCurrent = null;
    };

    const clearInputs = () => {
      pressedKeys.clear();
      touchAnchor = null;
      touchCurrent = null;
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        clearInputs();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', clearInputs);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('touchstart', handleTouchStart, { passive: true });
    canvas.addEventListener('touchmove', handleTouchMove, { passive: false });
    canvas.addEventListener('touchend', handleTouchEnd);
    canvas.addEventListener('touchcancel', handleTouchEnd);

    let viewW = window.innerWidth;
    let viewH = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const handleResize = () => {
      viewW = window.innerWidth;
      viewH = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(viewW * dpr);
      canvas.height = Math.floor(viewH * dpr);
      canvas.style.width = `${viewW}px`;
      canvas.style.height = `${viewH}px`;
      baseZoom = viewW < 640 ? 0.78 : viewW < 1024 ? 0.9 : 1;
    };

    handleResize();
    window.addEventListener('resize', handleResize);

    let rafId = 0;
    let lastTime = performance.now();

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      const timeSec = now / 1000;
      lastTime = now;
      if (localPlayerIdRef.current) {
        myId = localPlayerIdRef.current;
      }

      zoomImpulse *= Math.exp(-7 * dt);
      const camZoom = baseZoom + zoomImpulse;

      // 1. Smooth deterministic kinematics + gentle drift reconciliation
      let localPlayer: ClientPlayer | undefined;
      for (const p of players.values()) {
        if (p.id === myId) localPlayer = p;
        if (!p.alive) continue;

        const isMe = p.id === myId;
        const desiredAngle = isMe && localDesiredAngle !== null ? localDesiredAngle : p.serverAngle;
        const aDiff = Math.atan2(
          Math.sin(desiredAngle - p.renderAngle),
          Math.cos(desiredAngle - p.renderAngle)
        );
        const maxTurn = TURN_SPEED * dt;
        if (Math.abs(aDiff) <= maxTurn) {
          p.renderAngle = desiredAngle;
        } else {
          p.renderAngle += Math.sign(aDiff) * maxTurn;
        }

        const prevRenderX = p.renderX;
        const prevRenderY = p.renderY;
        const speed = p.isBot ? BOT_SPEED : PLAYER_SPEED;
        const stepX = p.renderX + Math.cos(p.renderAngle) * speed * dt;
        const stepY = p.renderY + Math.sin(p.renderAngle) * speed * dt;

        p.renderX = Math.min(WORLD_SIZE - PLAYER_RADIUS, Math.max(PLAYER_RADIUS, stepX));
        p.renderY = Math.min(WORLD_SIZE - PLAYER_RADIUS, Math.max(PLAYER_RADIUS, stepY));

        const packetAge = Math.min(0.12, Math.max(0, (now - p.serverRecvAt) / 1000));
        const predX = Math.min(
          WORLD_SIZE - PLAYER_RADIUS,
          Math.max(PLAYER_RADIUS, p.serverX + Math.cos(p.serverAngle) * speed * packetAge)
        );
        const predY = Math.min(
          WORLD_SIZE - PLAYER_RADIUS,
          Math.max(PLAYER_RADIUS, p.serverY + Math.sin(p.serverAngle) * speed * packetAge)
        );

        const errDistSq = (predX - p.renderX) ** 2 + (predY - p.renderY) ** 2;
        if (errDistSq > 1600) {
          p.renderX = predX;
          p.renderY = predY;
        } else {
          const blend = 1 - Math.exp((isMe ? -9 : -15) * dt);
          p.renderX += (predX - p.renderX) * blend;
          p.renderY += (predY - p.renderY) * blend;
        }

        if (isMe) {
          const cx = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(p.renderX / CELL_SIZE)));
          const cy = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(p.renderY / CELL_SIZE)));
          const inOwn = grid[cy * GRID_SIZE + cx] === p.slot;

          if (!inOwn) {
            if (!p.wasOutside || p.localTrail.length === 0) {
              p.wasOutside = true;
              p.localTrail = [prevRenderX, prevRenderY, p.renderX, p.renderY];
            } else {
              const lastX = p.localTrail[p.localTrail.length - 2];
              const lastY = p.localTrail[p.localTrail.length - 1];
              if ((p.renderX - lastX) ** 2 + (p.renderY - lastY) ** 2 >= 16) {
                p.localTrail.push(p.renderX, p.renderY);
              }
            }
          } else if (p.wasOutside) {
            p.wasOutside = false;
            p.localTrail = [];
          }
        }
      }

      if (localPlayer && localPlayer.alive) {
        const camBlend = 1 - Math.exp(-16 * dt);
        camX += (localPlayer.renderX - camX) * camBlend;
        camY += (localPlayer.renderY - camY) * camBlend;
      }

      // 2. Clear and transform main viewport
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#E5EAF0';
      ctx.fillRect(0, 0, viewW, viewH);

      const halfViewW = viewW / (2 * camZoom);
      const halfViewH = viewH / (2 * camZoom);
      const viewLeft = camX - halfViewW - 80;
      const viewTop = camY - halfViewH - 80;
      const viewRight = camX + halfViewW + 80;
      const viewBottom = camY + halfViewH + 80;

      ctx.save();
      ctx.translate(viewW / 2, viewH / 2);
      ctx.scale(camZoom, camZoom);
      ctx.translate(-camX, -camY);

      // 3. Arena Floor & Architectural Grid
      const arenaLeft = Math.max(0, viewLeft);
      const arenaTop = Math.max(0, viewTop);
      const arenaRight = Math.min(WORLD_SIZE, viewRight);
      const arenaBottom = Math.min(WORLD_SIZE, viewBottom);

      if (arenaRight > arenaLeft && arenaBottom > arenaTop) {
        ctx.fillStyle = '#F8FAFC';
        ctx.fillRect(arenaLeft, arenaTop, arenaRight - arenaLeft, arenaBottom - arenaTop);

        const gridStep = CELL_SIZE * 4;
        const startGx = Math.floor(arenaLeft / gridStep) * gridStep;
        const startGy = Math.floor(arenaTop / gridStep) * gridStep;

        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let gx = startGx; gx <= arenaRight; gx += gridStep) {
          ctx.moveTo(gx, arenaTop);
          ctx.lineTo(gx, arenaBottom);
        }
        for (let gy = startGy; gy <= arenaBottom; gy += gridStep) {
          ctx.moveTo(arenaLeft, gy);
          ctx.lineTo(arenaRight, gy);
        }
        ctx.stroke();

        // Subtle architectural intersection dots
        ctx.fillStyle = '#CBD5E1';
        for (let gx = startGx; gx <= arenaRight; gx += gridStep) {
          for (let gy = startGy; gy <= arenaBottom; gy += gridStep) {
            ctx.fillRect(gx - 1, gy - 1, 2, 2);
          }
        }
      }

      // Crisp Arena Outer Shadow & Boundary Frame
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.08)';
      ctx.lineWidth = 10;
      ctx.strokeRect(0, 0, WORLD_SIZE, WORLD_SIZE);

      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 3.5;
      ctx.strokeRect(0, 0, WORLD_SIZE, WORLD_SIZE);

      // 4. Unified Soft Ambient Shadow + Smooth Marching-Squares Territory Layer
      if (arenaRight > arenaLeft && arenaBottom > arenaTop) {
        const srcScale = TILE_PX / CELL_SIZE;

        // Ambient shadow blit
        const shScale = srcScale * AMBIENT_SCALE;
        const shx = Math.max(0, Math.floor(arenaLeft * shScale));
        const shy = Math.max(0, Math.floor(arenaTop * shScale));
        const shR = Math.min(shadowCanvas.width, Math.ceil(arenaRight * shScale));
        const shB = Math.min(shadowCanvas.height, Math.ceil((arenaBottom + 24) * shScale));
        const shW = shR - shx;
        const shH = shB - shy;
        if (shW > 0 && shH > 0) {
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(
            shadowCanvas,
            shx,
            shy,
            shW,
            shH,
            shx / shScale,
            shy / shScale,
            shW / shScale,
            shH / shScale
          );
        }

        // Territory face + 3D paper thickness blit
        const sx = Math.max(0, Math.floor(arenaLeft * srcScale));
        const sy = Math.max(0, Math.floor(arenaTop * srcScale));
        const sRight = Math.min(territoryCanvas.width, Math.ceil(arenaRight * srcScale));
        const sBottom = Math.min(
          territoryCanvas.height,
          Math.ceil((arenaBottom + SHADOW_PX) * srcScale)
        );
        const sw = sRight - sx;
        const sh = sBottom - sy;
        if (sw > 0 && sh > 0) {
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(
            territoryCanvas,
            sx,
            sy,
            sw,
            sh,
            sx / srcScale,
            sy / srcScale,
            sw / srcScale,
            sh / srcScale
          );
        }
      }

      // 5. Layered Satin Ribbon Trails
      for (const p of players.values()) {
        if (!p.alive) continue;
        const pts = p.id === myId && p.localTrail.length >= 2 ? p.localTrail : p.trail;
        if (pts.length < 2) continue;

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        ctx.beginPath();
        ctx.moveTo(pts[0], pts[1]);
        for (let i = 2; i < pts.length; i += 2) {
          ctx.lineTo(pts[i], pts[i + 1]);
        }
        ctx.lineTo(p.renderX, p.renderY);

        // Ribbon soft shadow underneath
        ctx.save();
        ctx.translate(0, 5);
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
        ctx.lineWidth = 18;
        ctx.stroke();
        ctx.restore();

        // Outer soft halo
        ctx.strokeStyle = p.color.trail;
        ctx.lineWidth = 17;
        ctx.stroke();

        // Luminous inner satin core
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.48)';
        ctx.lineWidth = 5;
        ctx.stroke();

        ctx.restore();
      }

      // 6. Sleek Custom-Skin Gliders & Nametags
      for (const p of players.values()) {
        if (!p.alive) continue;
        if (
          p.renderX < viewLeft ||
          p.renderX > viewRight ||
          p.renderY < viewTop ||
          p.renderY > viewBottom
        ) {
          continue;
        }

        const isLeader = p.id === currentLeaderId;

        ctx.save();
        ctx.translate(p.renderX, p.renderY);

        ctx.save();
        ctx.rotate(p.renderAngle);
        drawPlayerSkin(ctx, p.skin, p.color, timeSec, 1);
        ctx.restore();

        if (isLeader) {
          ctx.save();
          ctx.translate(0, -29);
          ctx.fillStyle = '#F59E0B';
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(-7.5, 4);
          ctx.lineTo(-8.5, -4);
          ctx.lineTo(-3, 0);
          ctx.lineTo(0, -6.5);
          ctx.lineTo(3, 0);
          ctx.lineTo(8.5, -4);
          ctx.lineTo(7.5, 4);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }

        ctx.font = '600 12px "Plus Jakarta Sans", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        const labelY = isLeader ? -39 : -21;
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
        ctx.strokeText(p.name, 0, labelY);
        ctx.fillStyle = '#0F172A';
        ctx.fillText(p.name, 0, labelY);

        ctx.restore();
      }

      // 7. Particles & Floating Capture Popups
      for (let i = particles.length - 1; i >= 0; i--) {
        const pt = particles[i];
        pt.life += dt;
        if (pt.life >= pt.maxLife) {
          particles.splice(i, 1);
          continue;
        }
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        pt.vx *= 0.92;
        pt.vy *= 0.92;
        pt.rot += pt.vRot * dt;

        const alpha = 1 - pt.life / pt.maxLife;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(pt.x, pt.y);
        ctx.rotate(pt.rot);
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.roundRect(-pt.size / 2, -pt.size / 2, pt.size, pt.size, 2);
        ctx.fill();
        ctx.restore();
      }

      for (let i = floatingTexts.length - 1; i >= 0; i--) {
        const ft = floatingTexts[i];
        ft.life += dt;
        if (ft.life >= ft.maxLife) {
          floatingTexts.splice(i, 1);
          continue;
        }
        const progress = ft.life / ft.maxLife;
        const alpha = progress < 0.2 ? progress / 0.2 : 1 - (progress - 0.2) / 0.8;
        const yOff = ft.y - progress * 30;
        ctx.save();
        ctx.globalAlpha = Math.max(0, alpha);
        ctx.font = '700 16px "Outfit", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.lineWidth = 4;
        ctx.strokeStyle = '#FFFFFF';
        ctx.strokeText(ft.text, ft.x, yOff);
        ctx.fillStyle = ft.color;
        ctx.fillText(ft.text, ft.x, yOff);
        ctx.restore();
      }

      ctx.restore();

      // 8. Touch virtual joystick feedback
      if (touchAnchor && touchCurrent) {
        ctx.save();
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.18)';
        ctx.fillStyle = 'rgba(255, 255, 255, 0.38)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(touchAnchor.x, touchAnchor.y, 44, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        const dx = touchCurrent.x - touchAnchor.x;
        const dy = touchCurrent.y - touchAnchor.y;
        const dist = Math.hypot(dx, dy);
        const clamped = Math.min(34, dist);
        const ang = Math.atan2(dy, dx);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
        ctx.beginPath();
        ctx.arc(
          touchAnchor.x + Math.cos(ang) * clamped,
          touchAnchor.y + Math.sin(ang) * clamped,
          16,
          0,
          Math.PI * 2
        );
        ctx.fill();
        ctx.restore();
      }

      // 9. Bottom-Right Minimap Update
      const miniCanvas = minimapCanvasRef.current;
      if (miniCanvas) {
        const mCtx = miniCanvas.getContext('2d');
        if (mCtx) {
          const mw = miniCanvas.width;
          const mh = miniCanvas.height;
          mCtx.clearRect(0, 0, mw, mh);
          mCtx.imageSmoothingEnabled = true;
          mCtx.drawImage(miniBuffer, 0, 0, mw, mh);

          const scaleX = mw / WORLD_SIZE;
          const scaleY = mh / WORLD_SIZE;

          const vx = (camX - halfViewW) * scaleX;
          const vy = (camY - halfViewH) * scaleY;
          const vw = halfViewW * 2 * scaleX;
          const vh = halfViewH * 2 * scaleY;
          mCtx.strokeStyle = 'rgba(15, 23, 42, 0.26)';
          mCtx.lineWidth = 1;
          mCtx.strokeRect(vx, vy, vw, vh);

          for (const p of players.values()) {
            if (!p.alive) continue;
            const mx = p.renderX * scaleX;
            const my = p.renderY * scaleY;
            const isMe = p.id === myId;

            if (isMe) {
              mCtx.fillStyle = '#FFFFFF';
              mCtx.beginPath();
              mCtx.arc(mx, my, 5.4, 0, Math.PI * 2);
              mCtx.fill();

              mCtx.fillStyle = p.color.fill;
              mCtx.beginPath();
              mCtx.arc(mx, my, 3.7, 0, Math.PI * 2);
              mCtx.fill();

              mCtx.strokeStyle = '#0F172A';
              mCtx.lineWidth = 1.25;
              mCtx.beginPath();
              mCtx.arc(mx, my, 5.4, 0, Math.PI * 2);
              mCtx.stroke();
            } else {
              mCtx.fillStyle = '#FFFFFF';
              mCtx.beginPath();
              mCtx.arc(mx, my, 3.2, 0, Math.PI * 2);
              mCtx.fill();

              mCtx.fillStyle = p.color.fill;
              mCtx.beginPath();
              mCtx.arc(mx, my, 2.2, 0, Math.PI * 2);
              mCtx.fill();
            }
          }
        }
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', clearInputs);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('touchstart', handleTouchStart);
      canvas.removeEventListener('touchmove', handleTouchMove);
      canvas.removeEventListener('touchend', handleTouchEnd);
      canvas.removeEventListener('touchcancel', handleTouchEnd);
      window.removeEventListener('resize', handleResize);
    };
  }, [minimapCanvasRef, worldRef]);

  return (
    <canvas
      ref={canvasRef}
      className="block h-full w-full touch-none select-none cursor-crosshair"
    />
  );
};
