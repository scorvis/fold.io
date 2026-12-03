import { WebSocket } from 'ws';
import {
  BOT_SPEED,
  CELL_SIZE,
  type CaptureEvent,
  type EliminationInfo,
  GRID_SIZE,
  type LeaderboardEntry,
  PLAYER_RADIUS,
  PLAYER_SPEED,
  type PaletteColor,
  type PlayerInitState,
  type PlayerTickState,
  SKINS,
  SPAWN_HALF_SIZE,
  type ServerMessage,
  type SkinId,
  TICK_RATE,
  TRAIL_SAMPLE_DIST,
  TURN_SPEED,
  WORLD_SIZE,
  encodeGridRle,
  getOverflowColor,
} from '../shared/protocol.ts';

const TOTAL_CELLS = GRID_SIZE * GRID_SIZE;
const TARGET_PUBLIC_BOTS = 10;
const BOT_NAMES = [
  'Kite',
  'Nova',
  'Drift',
  'Vex',
  'Sora',
  'Flux',
  'Milo',
  'Echo',
  'Zephyr',
  'Orion',
  'Luna',
  'Blitz',
  'Riven',
  'Juno',
];

export interface ServerPlayer {
  id: string;
  slot: number;
  name: string;
  colorIndex: number;
  color: PaletteColor;
  skin: SkinId;
  ws: WebSocket | null;
  isBot: boolean;
  x: number;
  y: number;
  angle: number;
  targetAngle: number;
  alive: boolean;
  kills: number;
  territoryCount: number;
  peakPercent: number;
  spawnTime: number;
  trailPoints: number[]; // flat [x, y, ...]
  trailCells: Set<number>;
  trailRev: number;
  lastSentTrailRev: number;
  botHomeX: number;
  botHomeY: number;
  botNextDecisionAt: number;
  botLoopDir: number;
  botExcursionLimit: number;
  botDeathTime: number;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ex = px - x1;
    const ey = py - y1;
    return ex * ex + ey * ey;
  }
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

function normalizeAngleDiff(target: number, current: number): number {
  return Math.atan2(Math.sin(target - current), Math.cos(target - current));
}

export class GameRoom {
  public readonly code: string;
  public readonly isPublic: boolean;
  public readonly grid = new Uint8Array(TOTAL_CELLS);
  public readonly players = new Map<string, ServerPlayer>();
  private readonly usedSlots = new Set<number>();
  private tickCount = 0;
  private lastActivity = Date.now();

  // Pre-allocated zero-GC BFS buffers for territory flood-fill
  private readonly bfsVisited = new Uint8Array(TOTAL_CELLS);
  private readonly bfsQueue = new Int32Array(TOTAL_CELLS);

  // Track cells modified during a single tick for compact delta broadcasting
  private readonly dirtyMap = new Map<number, number>(); // cellIdx -> newSlot

  constructor(code: string, isPublic = false) {
    this.code = code;
    this.isPublic = isPublic;
    if (isPublic) {
      this.spawnInitialPublicBots();
    }
  }

  public get humanCount(): number {
    let count = 0;
    for (const p of this.players.values()) {
      if (!p.isBot) count++;
    }
    return count;
  }

  public get isEmpty(): boolean {
    return this.humanCount === 0;
  }

  public get idleMs(): number {
    return Date.now() - this.lastActivity;
  }

  private allocateSlot(): number | null {
    for (let s = 1; s <= 250; s++) {
      if (!this.usedSlots.has(s)) {
        this.usedSlots.add(s);
        return s;
      }
    }
    return null;
  }

  private pickAvailableColorIndex(preferred: number): number {
    const taken = new Set<number>();
    for (const p of this.players.values()) {
      taken.add(p.colorIndex);
    }
    if (!taken.has(preferred) && preferred >= 0) {
      return preferred;
    }
    for (let i = 0; i < 8; i++) {
      if (!taken.has(i)) return i;
    }
    let idx = 8;
    while (taken.has(idx)) idx++;
    return idx;
  }

  private findSafeSpawnCell(): { gx: number; gy: number } {
    const margin = 20;
    let bestGx = Math.floor(GRID_SIZE / 2);
    let bestGy = Math.floor(GRID_SIZE / 2);
    let bestScore = -Infinity;

    for (let attempt = 0; attempt < 50; attempt++) {
      const gx = margin + Math.floor(Math.random() * (GRID_SIZE - margin * 2));
      const gy = margin + Math.floor(Math.random() * (GRID_SIZE - margin * 2));

      let minPlayerDistSq = Infinity;
      for (const p of this.players.values()) {
        if (!p.alive) continue;
        const px = p.x / CELL_SIZE;
        const py = p.y / CELL_SIZE;
        const dSq = (px - gx) * (px - gx) + (py - gy) * (py - gy);
        if (dSq < minPlayerDistSq) minPlayerDistSq = dSq;
      }

      let occupiedCount = 0;
      for (let dy = -SPAWN_HALF_SIZE - 2; dy <= SPAWN_HALF_SIZE + 2; dy++) {
        for (let dx = -SPAWN_HALF_SIZE - 2; dx <= SPAWN_HALF_SIZE + 2; dx++) {
          const idx = (gy + dy) * GRID_SIZE + (gx + dx);
          if (this.grid[idx] !== 0) occupiedCount++;
        }
      }

      const distScore = Math.min(minPlayerDistSq, 2500);
      const score = distScore - occupiedCount * 20;
      if (score > bestScore) {
        bestScore = score;
        bestGx = gx;
        bestGy = gy;
      }
    }

    return { gx: bestGx, gy: bestGy };
  }

  private setCell(idx: number, newSlot: number): void {
    const prev = this.grid[idx];
    if (prev === newSlot) return;
    if (prev !== 0) {
      const prevOwner = this.findPlayerBySlot(prev);
      if (prevOwner && prevOwner.territoryCount > 0) {
        prevOwner.territoryCount--;
      }
    }
    this.grid[idx] = newSlot;
    if (newSlot !== 0) {
      const newOwner = this.findPlayerBySlot(newSlot);
      if (newOwner) {
        newOwner.territoryCount++;
        const pct = (newOwner.territoryCount / TOTAL_CELLS) * 100;
        if (pct > newOwner.peakPercent) {
          newOwner.peakPercent = pct;
        }
      }
    }
    this.dirtyMap.set(idx, newSlot);
  }

  private findPlayerBySlot(slot: number): ServerPlayer | undefined {
    for (const p of this.players.values()) {
      if (p.slot === slot) return p;
    }
    return undefined;
  }

  private spawnPlayerOnBoard(player: ServerPlayer): void {
    const { gx, gy } = this.findSafeSpawnCell();
    player.x = (gx + 0.5) * CELL_SIZE;
    player.y = (gy + 0.5) * CELL_SIZE;
    const initialAngle = Math.random() * Math.PI * 2 - Math.PI;
    player.angle = initialAngle;
    player.targetAngle = initialAngle;
    player.alive = true;
    player.kills = 0;
    player.territoryCount = 0;
    player.spawnTime = Date.now();
    player.trailPoints = [];
    player.trailCells.clear();
    player.trailRev++;

    for (let dy = -SPAWN_HALF_SIZE; dy <= SPAWN_HALF_SIZE; dy++) {
      for (let dx = -SPAWN_HALF_SIZE; dx <= SPAWN_HALF_SIZE; dx++) {
        const idx = (gy + dy) * GRID_SIZE + (gx + dx);
        this.setCell(idx, player.slot);
      }
    }
    player.peakPercent = (player.territoryCount / TOTAL_CELLS) * 100;
    player.botHomeX = player.x;
    player.botHomeY = player.y;
    player.botNextDecisionAt = 0;
    player.botLoopDir = Math.random() < 0.5 ? 1 : -1;
    player.botExcursionLimit = 14 + Math.floor(Math.random() * 20);
  }

  private spawnInitialPublicBots(): void {
    for (let i = 0; i < TARGET_PUBLIC_BOTS; i++) {
      const slot = this.allocateSlot();
      if (slot === null) break;
      const botId = `bot-${i + 1}-${Math.random().toString(36).slice(2, 6)}`;
      const name = BOT_NAMES[i % BOT_NAMES.length];
      const colorIndex = this.pickAvailableColorIndex(i % 8);
      const color = getOverflowColor(colorIndex);
      const skin = SKINS[i % SKINS.length].id;

      const bot: ServerPlayer = {
        id: botId,
        slot,
        name,
        colorIndex,
        color,
        skin,
        ws: null,
        isBot: true,
        x: WORLD_SIZE / 2,
        y: WORLD_SIZE / 2,
        angle: 0,
        targetAngle: 0,
        alive: true,
        kills: 0,
        territoryCount: 0,
        peakPercent: 0,
        spawnTime: Date.now(),
        trailPoints: [],
        trailCells: new Set<number>(),
        trailRev: 1,
        lastSentTrailRev: 0,
        botHomeX: WORLD_SIZE / 2,
        botHomeY: WORLD_SIZE / 2,
        botNextDecisionAt: 0,
        botLoopDir: i % 2 === 0 ? 1 : -1,
        botExcursionLimit: 14 + (i % 16),
        botDeathTime: 0,
      };
      this.players.set(botId, bot);
      this.spawnPlayerOnBoard(bot);
    }
    // Pre-warm bots briefly so the arena has live shapes when the first player joins
    for (let t = 0; t < 65; t++) {
      this.step(true);
    }
    this.dirtyMap.clear();
  }

  public addPlayer(
    id: string,
    name: string,
    preferredColorIndex: number,
    skin: SkinId,
    ws: WebSocket
  ): ServerPlayer | null {
    const slot = this.allocateSlot();
    if (slot === null) return null;

    this.lastActivity = Date.now();
    const colorIndex = this.pickAvailableColorIndex(preferredColorIndex);
    const color = getOverflowColor(colorIndex);

    const player: ServerPlayer = {
      id,
      slot,
      name,
      colorIndex,
      color,
      skin,
      ws,
      isBot: false,
      x: WORLD_SIZE / 2,
      y: WORLD_SIZE / 2,
      angle: 0,
      targetAngle: 0,
      alive: true,
      kills: 0,
      territoryCount: 0,
      peakPercent: 0,
      spawnTime: Date.now(),
      trailPoints: [],
      trailCells: new Set<number>(),
      trailRev: 1,
      lastSentTrailRev: 0,
      botHomeX: WORLD_SIZE / 2,
      botHomeY: WORLD_SIZE / 2,
      botNextDecisionAt: 0,
      botLoopDir: 1,
      botExcursionLimit: 20,
      botDeathTime: 0,
    };

    this.players.set(id, player);
    this.spawnPlayerOnBoard(player);

    // Send full room_joined snapshot to joining player
    const initPlayers: PlayerInitState[] = [];
    for (const p of this.players.values()) {
      initPlayers.push({
        id: p.id,
        slot: p.slot,
        name: p.name,
        color: p.color,
        skin: p.skin,
        isBot: p.isBot,
        x: Math.round(p.x * 10) / 10,
        y: Math.round(p.y * 10) / 10,
        angle: p.angle,
        alive: p.alive,
        kills: p.kills,
        territoryCount: p.territoryCount,
        trail: p.trailPoints,
        trailRev: p.trailRev,
      });
    }

    this.sendTo(ws, {
      type: 'room_joined',
      roomCode: this.code,
      isPublic: this.isPublic,
      playerId: player.id,
      slot: player.slot,
      gridSize: GRID_SIZE,
      cellSize: CELL_SIZE,
      gridRle: encodeGridRle(this.grid),
      players: initPlayers,
    });

    // Notify existing players about the new player and any initial territory changes
    const joinMsg: ServerMessage = {
      type: 'player_joined',
      player: initPlayers.find((p) => p.id === player.id)!,
    };
    for (const p of this.players.values()) {
      if (p.id !== player.id) {
        this.sendTo(p.ws, joinMsg);
      }
    }

    this.flushDirtyGrid([]);
    return player;
  }

  public respawnPlayer(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player || player.alive) return;
    this.lastActivity = Date.now();
    this.clearPlayerTerritory(player.slot);
    this.spawnPlayerOnBoard(player);
    this.flushDirtyGrid([]);
  }

  public removePlayer(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player) return;
    this.lastActivity = Date.now();
    this.clearPlayerTerritory(player.slot);
    this.players.delete(playerId);
    this.usedSlots.delete(player.slot);

    this.broadcast({
      type: 'player_left',
      playerId: player.id,
      slot: player.slot,
    });
    this.flushDirtyGrid([]);
  }

  public setSteer(playerId: string, angle: number): void {
    const player = this.players.get(playerId);
    if (!player || !player.alive || !Number.isFinite(angle)) return;
    player.targetAngle = angle;
  }

  private clearPlayerTerritory(slot: number): void {
    for (let i = 0; i < TOTAL_CELLS; i++) {
      if (this.grid[i] === slot) {
        this.setCell(i, 0);
      }
    }
  }

  private captureTerritory(player: ServerPlayer): number {
    let gained = 0;

    // 1. Convert all trail cells into player's territory
    for (const idx of player.trailCells) {
      if (this.grid[idx] !== player.slot) {
        this.setCell(idx, player.slot);
        gained++;
      }
    }

    // 2. Flood-fill from outside border to find non-enclosed cells
    const visited = this.bfsVisited;
    const queue = this.bfsQueue;
    visited.fill(0);
    let head = 0;
    let tail = 0;

    // Seed top & bottom edges
    for (let x = 0; x < GRID_SIZE; x++) {
      const topIdx = x;
      if (this.grid[topIdx] !== player.slot && visited[topIdx] === 0) {
        visited[topIdx] = 1;
        queue[tail++] = topIdx;
      }
      const botIdx = (GRID_SIZE - 1) * GRID_SIZE + x;
      if (this.grid[botIdx] !== player.slot && visited[botIdx] === 0) {
        visited[botIdx] = 1;
        queue[tail++] = botIdx;
      }
    }

    // Seed left & right edges
    for (let y = 1; y < GRID_SIZE - 1; y++) {
      const leftIdx = y * GRID_SIZE;
      if (this.grid[leftIdx] !== player.slot && visited[leftIdx] === 0) {
        visited[leftIdx] = 1;
        queue[tail++] = leftIdx;
      }
      const rightIdx = y * GRID_SIZE + (GRID_SIZE - 1);
      if (this.grid[rightIdx] !== player.slot && visited[rightIdx] === 0) {
        visited[rightIdx] = 1;
        queue[tail++] = rightIdx;
      }
    }

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % GRID_SIZE;
      const y = (idx - x) / GRID_SIZE;

      if (x > 0) {
        const n = idx - 1;
        if (visited[n] === 0 && this.grid[n] !== player.slot) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (x < GRID_SIZE - 1) {
        const n = idx + 1;
        if (visited[n] === 0 && this.grid[n] !== player.slot) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (y > 0) {
        const n = idx - GRID_SIZE;
        if (visited[n] === 0 && this.grid[n] !== player.slot) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (y < GRID_SIZE - 1) {
        const n = idx + GRID_SIZE;
        if (visited[n] === 0 && this.grid[n] !== player.slot) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
    }

    // 3. Fill all unvisited cells that are not already owned by player
    for (let i = 0; i < TOTAL_CELLS; i++) {
      if (visited[i] === 0 && this.grid[i] !== player.slot) {
        this.setCell(i, player.slot);
        gained++;
      }
    }

    // 4. Close any 1-cell neutral pinholes, dents, or 1-cell-wide slits/stripes
    // so captured areas remain completely solid with zero micro-gaps.
    const slot = player.slot;
    for (let pass = 0; pass < 2; pass++) {
      let fixed = 0;
      for (let y = 1; y < GRID_SIZE - 1; y++) {
        const rowOffset = y * GRID_SIZE;
        for (let x = 1; x < GRID_SIZE - 1; x++) {
          const idx = rowOffset + x;
          if (this.grid[idx] !== 0) continue;
          const n = this.grid[idx - GRID_SIZE] === slot;
          const s = this.grid[idx + GRID_SIZE] === slot;
          const w = this.grid[idx - 1] === slot;
          const e = this.grid[idx + 1] === slot;
          const count = (n ? 1 : 0) + (s ? 1 : 0) + (w ? 1 : 0) + (e ? 1 : 0);
          if (count >= 3 || (n && s) || (w && e)) {
            this.setCell(idx, slot);
            gained++;
            fixed++;
          }
        }
      }
      if (fixed === 0) break;
    }

    player.trailCells.clear();
    player.trailPoints = [];
    player.trailRev++;

    return gained;
  }

  private eliminatePlayer(
    victim: ServerPlayer,
    killer: ServerPlayer | null,
    reason: EliminationInfo['reason'],
    silent = false
  ): void {
    if (!victim.alive) return;
    victim.alive = false;
    victim.botDeathTime = Date.now();
    victim.trailCells.clear();
    victim.trailPoints = [];
    victim.trailRev++;
    this.clearPlayerTerritory(victim.slot);

    if (killer && killer.id !== victim.id) {
      killer.kills++;
    }

    if (silent) return;

    const info: EliminationInfo = {
      victimId: victim.id,
      victimName: victim.name,
      killerId: killer ? killer.id : null,
      killerName: killer ? killer.name : null,
      reason,
      peakPercent: Math.round(victim.peakPercent * 10) / 10,
      kills: victim.kills,
      survivalMs: Date.now() - victim.spawnTime,
      x: Math.round(victim.x),
      y: Math.round(victim.y),
    };

    this.broadcast({
      type: 'player_eliminated',
      info,
    });
  }

  private updateBots(now: number, silent: boolean): void {
    for (const bot of this.players.values()) {
      if (!bot.isBot) continue;

      if (!bot.alive) {
        if (silent || now - bot.botDeathTime >= 1800) {
          this.clearPlayerTerritory(bot.slot);
          this.spawnPlayerOnBoard(bot);
        }
        continue;
      }

      const cx = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(bot.x / CELL_SIZE)));
      const cy = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(bot.y / CELL_SIZE)));
      const inOwn = this.grid[cy * GRID_SIZE + cx] === bot.slot;

      if (inOwn) {
        bot.botHomeX = bot.x;
        bot.botHomeY = bot.y;
      }

      if (now < bot.botNextDecisionAt && !silent) continue;
      bot.botNextDecisionAt = now + 90 + Math.random() * 80;

      // 1. Arena edge avoidance
      const margin = 170;
      if (
        bot.x < margin ||
        bot.x > WORLD_SIZE - margin ||
        bot.y < margin ||
        bot.y > WORLD_SIZE - margin
      ) {
        const toCenter = Math.atan2(WORLD_SIZE / 2 - bot.y, WORLD_SIZE / 2 - bot.x);
        bot.targetAngle = toCenter + (Math.random() - 0.5) * 0.4;
        continue;
      }

      // 2. Threat detection & opportunistic trail hunting
      let nearestThreatDistSq = Infinity;
      let bestPreyX = 0;
      let bestPreyY = 0;
      let bestPreyDistSq = 440 * 440;
      let foundPrey = false;

      for (const other of this.players.values()) {
        if (other.id === bot.id || !other.alive) continue;

        const dHeadSq = (other.x - bot.x) ** 2 + (other.y - bot.y) ** 2;
        if (dHeadSq < nearestThreatDistSq) {
          nearestThreatDistSq = dHeadSq;
        }

        // Hunt exposed rival trail points
        if (other.trailPoints.length >= 4) {
          for (let k = 0; k < other.trailPoints.length; k += 4) {
            const tx = other.trailPoints[k];
            const ty = other.trailPoints[k + 1];
            const dSq = (tx - bot.x) ** 2 + (ty - bot.y) ** 2;
            if (dSq < bestPreyDistSq) {
              bestPreyDistSq = dSq;
              bestPreyX = tx;
              bestPreyY = ty;
              foundPrey = true;
            }
          }
        }
      }

      const trailCount = bot.trailPoints.length / 2;

      // 3. Return home if trail is long or rival head is getting close
      if (
        !inOwn &&
        (trailCount >= bot.botExcursionLimit ||
          (trailCount >= 4 && nearestThreatDistSq < 210 * 210))
      ) {
        bot.targetAngle = Math.atan2(bot.botHomeY - bot.y, bot.botHomeX - bot.x);
        continue;
      }

      // 4. Attack nearby rival trail if safe to do so
      if (foundPrey && (inOwn || trailCount < 16)) {
        bot.targetAngle = Math.atan2(bestPreyY - bot.y, bestPreyX - bot.x);
        continue;
      }

      // 5. Smooth curved territory sweep
      if (inOwn) {
        if (Math.random() < 0.08) {
          bot.botLoopDir = Math.random() < 0.5 ? 1 : -1;
          bot.botExcursionLimit = 14 + Math.floor(Math.random() * 22);
        }
        bot.targetAngle = bot.angle + (Math.random() - 0.5) * 0.45;
      } else {
        bot.targetAngle = bot.angle + bot.botLoopDir * (0.14 + Math.random() * 0.14);
      }
    }
  }

  public step(silent = false): void {
    if (!silent && !this.isPublic && this.players.size === 0) return;
    if (!silent && this.isPublic && this.humanCount === 0) return;
    this.tickCount++;
    this.lastActivity = Date.now();
    const dt = 1 / TICK_RATE;
    const captures: CaptureEvent[] = [];

    if (this.isPublic) {
      this.updateBots(this.lastActivity, silent);
    }

    // 1. Move players and detect wall / capture
    for (const player of this.players.values()) {
      if (!player.alive) continue;

      const diff = normalizeAngleDiff(player.targetAngle, player.angle);
      const maxTurn = TURN_SPEED * dt;
      if (Math.abs(diff) <= maxTurn) {
        player.angle = player.targetAngle;
      } else {
        player.angle += Math.sign(diff) * maxTurn;
      }

      const prevX = player.x;
      const prevY = player.y;
      const speed = player.isBot ? BOT_SPEED : PLAYER_SPEED;
      const nx = Math.min(
        WORLD_SIZE - PLAYER_RADIUS,
        Math.max(PLAYER_RADIUS, prevX + Math.cos(player.angle) * speed * dt)
      );
      const ny = Math.min(
        WORLD_SIZE - PLAYER_RADIUS,
        Math.max(PLAYER_RADIUS, prevY + Math.sin(player.angle) * speed * dt)
      );

      player.x = nx;
      player.y = ny;

      const cx = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(nx / CELL_SIZE)));
      const cy = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(ny / CELL_SIZE)));
      const cellIdx = cy * GRID_SIZE + cx;

      if (this.grid[cellIdx] !== player.slot) {
        // Outside own territory: record trail anchor + smooth ribbon-width trail cells
        if (player.trailPoints.length === 0) {
          player.trailPoints.push(Math.round(prevX), Math.round(prevY));
        }

        const steps = Math.max(
          1,
          Math.ceil(Math.hypot(nx - prevX, ny - prevY) / (CELL_SIZE * 0.4))
        );
        const brushRadiusSq = 8.5 * 8.5;
        for (let s = 0; s <= steps; s++) {
          const sx = prevX + ((nx - prevX) * s) / steps;
          const sy = prevY + ((ny - prevY) * s) / steps;
          const scx = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(sx / CELL_SIZE)));
          const scy = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(sy / CELL_SIZE)));

          for (let dy = -1; dy <= 1; dy++) {
            const ncy = scy + dy;
            if (ncy < 0 || ncy >= GRID_SIZE) continue;
            const cellCenterY = (ncy + 0.5) * CELL_SIZE;
            for (let dx = -1; dx <= 1; dx++) {
              const ncx = scx + dx;
              if (ncx < 0 || ncx >= GRID_SIZE) continue;
              const cellCenterX = (ncx + 0.5) * CELL_SIZE;
              const ddx = cellCenterX - sx;
              const ddy = cellCenterY - sy;
              if (dx === 0 && dy === 0 || ddx * ddx + ddy * ddy <= brushRadiusSq) {
                const sIdx = ncy * GRID_SIZE + ncx;
                if (this.grid[sIdx] !== player.slot) {
                  player.trailCells.add(sIdx);
                }
              }
            }
          }
        }

        const lastX = player.trailPoints[player.trailPoints.length - 2];
        const lastY = player.trailPoints[player.trailPoints.length - 1];
        if ((nx - lastX) * (nx - lastX) + (ny - lastY) * (ny - lastY) >= TRAIL_SAMPLE_DIST * TRAIL_SAMPLE_DIST) {
          player.trailPoints.push(Math.round(nx), Math.round(ny));
          player.trailRev++;
        }
      } else if (player.trailCells.size > 0) {
        // Stamp final entry segment from prev -> next before closing loop so no edge pinhole remains
        const steps = Math.max(
          1,
          Math.ceil(Math.hypot(nx - prevX, ny - prevY) / (CELL_SIZE * 0.4))
        );
        const brushRadiusSq = 8.5 * 8.5;
        for (let s = 0; s <= steps; s++) {
          const sx = prevX + ((nx - prevX) * s) / steps;
          const sy = prevY + ((ny - prevY) * s) / steps;
          const scx = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(sx / CELL_SIZE)));
          const scy = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(sy / CELL_SIZE)));

          for (let dy = -1; dy <= 1; dy++) {
            const ncy = scy + dy;
            if (ncy < 0 || ncy >= GRID_SIZE) continue;
            const cellCenterY = (ncy + 0.5) * CELL_SIZE;
            for (let dx = -1; dx <= 1; dx++) {
              const ncx = scx + dx;
              if (ncx < 0 || ncx >= GRID_SIZE) continue;
              const cellCenterX = (ncx + 0.5) * CELL_SIZE;
              const ddx = cellCenterX - sx;
              const ddy = cellCenterY - sy;
              if (dx === 0 && dy === 0 || ddx * ddx + ddy * ddy <= brushRadiusSq) {
                const sIdx = ncy * GRID_SIZE + ncx;
                if (this.grid[sIdx] !== player.slot) {
                  player.trailCells.add(sIdx);
                }
              }
            }
          }
        }

        // Re-entered own territory -> capture enclosed region!
        const gained = this.captureTerritory(player);
        if (gained > 0) {
          captures.push({
            slot: player.slot,
            playerId: player.id,
            cellsGained: gained,
            x: Math.round(nx),
            y: Math.round(ny),
          });
        }
      }
    }

    // 2. Trail-cutting and head-on collisions
    const activePlayers = Array.from(this.players.values()).filter((p) => p.alive);
    const hitRadiusSq = (PLAYER_RADIUS + 7) * (PLAYER_RADIUS + 7);
    const headRadiusSq = (PLAYER_RADIUS * 1.75) * (PLAYER_RADIUS * 1.75);

    for (let i = 0; i < activePlayers.length; i++) {
      const attacker = activePlayers[i];
      if (!attacker.alive) continue;

      for (let j = 0; j < activePlayers.length; j++) {
        if (i === j) continue;
        const victim = activePlayers[j];
        if (!victim.alive) continue;

        // Check attacker hitting victim's trail
        const pts = victim.trailPoints;
        let cutTrail = false;
        if (pts.length >= 2) {
          // Check segments between sampled points
          for (let k = 0; k < pts.length - 2; k += 2) {
            if (
              pointToSegmentDistSq(
                attacker.x,
                attacker.y,
                pts[k],
                pts[k + 1],
                pts[k + 2],
                pts[k + 3]
              ) <= hitRadiusSq
            ) {
              cutTrail = true;
              break;
            }
          }
          // Check final segment from last sampled point to victim's live head
          if (
            !cutTrail &&
            pointToSegmentDistSq(
              attacker.x,
              attacker.y,
              pts[pts.length - 2],
              pts[pts.length - 1],
              victim.x,
              victim.y
            ) <= hitRadiusSq
          ) {
            // Avoid counting pure head-on as trail cut if heads are touching
            const dx = attacker.x - victim.x;
            const dy = attacker.y - victim.y;
            if (dx * dx + dy * dy > headRadiusSq) {
              cutTrail = true;
            }
          }
        }

        if (cutTrail) {
          this.eliminatePlayer(victim, attacker, 'trail_cut', silent);
          continue;
        }

        // Head-to-head collision
        const hdx = attacker.x - victim.x;
        const hdy = attacker.y - victim.y;
        if (hdx * hdx + hdy * hdy <= headRadiusSq) {
          const attackerInHome = attacker.trailCells.size === 0;
          const victimInHome = victim.trailCells.size === 0;
          if (attackerInHome && !victimInHome) {
            this.eliminatePlayer(victim, attacker, 'head_on', silent);
          } else if (victimInHome && !attackerInHome) {
            this.eliminatePlayer(attacker, victim, 'head_on', silent);
            break;
          } else if (attacker.territoryCount > victim.territoryCount) {
            this.eliminatePlayer(victim, attacker, 'head_on', silent);
          } else if (victim.territoryCount > attacker.territoryCount) {
            this.eliminatePlayer(attacker, victim, 'head_on', silent);
            break;
          } else {
            this.eliminatePlayer(victim, attacker, 'head_on', silent);
            this.eliminatePlayer(attacker, victim, 'head_on', silent);
            break;
          }
        }
      }
    }

    // 3. Check if any alive player lost 100% of territory
    for (const player of this.players.values()) {
      if (player.alive && player.territoryCount <= 0) {
        this.eliminatePlayer(player, null, 'territory_lost', silent);
      }
    }

    if (silent) return;

    // 4. Flush grid deltas if any
    this.flushDirtyGrid(captures);

    // 5. Check for 99% full-board victory
    for (const player of this.players.values()) {
      if (player.alive && player.territoryCount >= TOTAL_CELLS * 0.99) {
        this.grid.fill(0);
        for (const p of this.players.values()) {
          p.territoryCount = 0;
          p.trailCells.clear();
          p.trailPoints = [];
          p.trailRev++;
          if (p.alive) {
            this.spawnPlayerOnBoard(p);
          }
        }
        this.dirtyMap.clear();
        this.broadcast({
          type: 'room_reset',
          winnerId: player.id,
          winnerName: player.name,
          winnerFill: player.color.fill,
          gridRle: encodeGridRle(this.grid),
        });
        break;
      }
    }

    // 6. Broadcast tick state snapshot
    const tickPlayers: PlayerTickState[] = [];
    const leaderboard: LeaderboardEntry[] = [];

    for (const p of this.players.values()) {
      const stateEntry: PlayerTickState = {
        id: p.id,
        slot: p.slot,
        x: Math.round(p.x * 10) / 10,
        y: Math.round(p.y * 10) / 10,
        angle: Math.round(p.angle * 1000) / 1000,
        alive: p.alive,
        kills: p.kills,
        territoryCount: p.territoryCount,
        trailRev: p.trailRev,
      };
      if (p.trailRev !== p.lastSentTrailRev) {
        stateEntry.trail = p.trailPoints;
        p.lastSentTrailRev = p.trailRev;
      }
      tickPlayers.push(stateEntry);

      if (p.alive) {
        leaderboard.push({
          id: p.id,
          slot: p.slot,
          name: p.name,
          fill: p.color.fill,
          percent: Math.round((p.territoryCount / TOTAL_CELLS) * 1000) / 10,
          kills: p.kills,
        });
      }
    }

    leaderboard.sort((a, b) => b.percent - a.percent || b.kills - a.kills);

    this.broadcast({
      type: 'state',
      tick: this.tickCount,
      serverTime: Date.now(),
      players: tickPlayers,
      leaderboard,
      totalPlayers: this.players.size,
    });
  }

  private flushDirtyGrid(captures: CaptureEvent[]): void {
    if (this.dirtyMap.size === 0 && captures.length === 0) return;

    // Convert dirtyMap into sorted compact runs [startIdx, count, slot, ...]
    const indices = Array.from(this.dirtyMap.keys()).sort((a, b) => a - b);
    const runs: number[] = [];

    if (indices.length > 0) {
      let runStart = indices[0];
      let runSlot = this.dirtyMap.get(runStart)!;
      let runCount = 1;

      for (let i = 1; i < indices.length; i++) {
        const idx = indices[i];
        const slot = this.dirtyMap.get(idx)!;
        if (idx === runStart + runCount && slot === runSlot) {
          runCount++;
        } else {
          runs.push(runStart, runCount, runSlot);
          runStart = idx;
          runSlot = slot;
          runCount = 1;
        }
      }
      runs.push(runStart, runCount, runSlot);
    }

    this.dirtyMap.clear();
    this.broadcast({
      type: 'grid_delta',
      runs,
      captures,
    });
  }

  private sendTo(ws: WebSocket | null, msg: ServerMessage): void {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private broadcast(msg: ServerMessage): void {
    if (this.humanCount === 0) return;
    const payload = JSON.stringify(msg);
    for (const p of this.players.values()) {
      if (p.ws && p.ws.readyState === WebSocket.OPEN) {
        p.ws.send(payload);
      }
    }
  }
}

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export class RoomManager {
  public readonly rooms = new Map<string, GameRoom>();
  private readonly playerRoomMap = new Map<string, GameRoom>();

  public generateRoomCode(): string {
    for (let attempt = 0; attempt < 20; attempt++) {
      let code = '';
      for (let i = 0; i < 6; i++) {
        code += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
      }
      if (!this.rooms.has(code) && code !== 'PUBLIC') {
        return code;
      }
    }
    return `RM${Date.now().toString(36).slice(-4).toUpperCase()}`;
  }

  public createPrivateRoom(): GameRoom {
    const code = this.generateRoomCode();
    const room = new GameRoom(code, false);
    this.rooms.set(code, room);
    return room;
  }

  public getOrCreatePublicRoom(): GameRoom {
    for (const room of this.rooms.values()) {
      if (room.isPublic && room.humanCount < 28) {
        return room;
      }
    }
    let idx = 1;
    while (this.rooms.has(idx === 1 ? 'ARENA1' : `ARENA${idx}`)) idx++;
    const code = idx === 1 ? 'ARENA1' : `ARENA${idx}`;
    const room = new GameRoom(code, true);
    this.rooms.set(code, room);
    return room;
  }

  public joinRoom(
    roomCode: string,
    playerId: string,
    name: string,
    colorIndex: number,
    skin: SkinId,
    ws: WebSocket
  ): GameRoom | null {
    this.leaveRoom(playerId);
    const normalized = roomCode.trim().toUpperCase();
    const room = this.rooms.get(normalized);
    if (!room) return null;

    const added = room.addPlayer(playerId, name, colorIndex, skin, ws);
    if (!added) return null;
    this.playerRoomMap.set(playerId, room);
    return room;
  }

  public attachPlayerToRoom(
    room: GameRoom,
    playerId: string,
    name: string,
    colorIndex: number,
    skin: SkinId,
    ws: WebSocket
  ): boolean {
    this.leaveRoom(playerId);
    const added = room.addPlayer(playerId, name, colorIndex, skin, ws);
    if (!added) return false;
    this.playerRoomMap.set(playerId, room);
    return true;
  }

  public leaveRoom(playerId: string): void {
    const room = this.playerRoomMap.get(playerId);
    if (!room) return;
    room.removePlayer(playerId);
    this.playerRoomMap.delete(playerId);
    if (room.isEmpty && !room.isPublic) {
      this.rooms.delete(room.code);
    }
  }

  public getPlayerRoom(playerId: string): GameRoom | undefined {
    return this.playerRoomMap.get(playerId);
  }

  public tickAll(): void {
    for (const [code, room] of this.rooms.entries()) {
      if (room.isEmpty && room.idleMs > 60_000) {
        this.rooms.delete(code);
        continue;
      }
      try {
        room.step();
      } catch (err) {
        console.error(`Error stepping room ${code}:`, err);
      }
    }
  }

  public getStats(): { activeRooms: number; activePlayers: number } {
    let activePlayers = 0;
    for (const room of this.rooms.values()) {
      activePlayers += room.humanCount;
    }
    return { activeRooms: this.rooms.size, activePlayers };
  }
}
