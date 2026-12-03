export const GRID_SIZE = 240;
export const CELL_SIZE = 14;
export const WORLD_SIZE = GRID_SIZE * CELL_SIZE; // 3360 x 3360
export const TICK_RATE = 30;
export const PLAYER_SPEED = 276; // world units per second (snappy & fast)
export const BOT_SPEED = 200; // calmer pace for bots
export const TURN_SPEED = 9.0; // radians per second for responsive steering
export const PLAYER_RADIUS = 13;
export const TRAIL_SAMPLE_DIST = 6;
export const SPAWN_HALF_SIZE = 4; // 9x9 initial territory (~126x126 world units)

export interface PaletteColor {
  name: string;
  fill: string;
  shadow: string;
  trail: string;
  light: string;
}

export const CURATED_PALETTE: PaletteColor[] = [
  {
    name: 'Coral',
    fill: '#F43F5E',
    shadow: '#BE123C',
    trail: 'rgba(244, 63, 94, 0.48)',
    light: '#FFE4E6',
  },
  {
    name: 'Cobalt',
    fill: '#2563EB',
    shadow: '#1D4ED8',
    trail: 'rgba(37, 99, 235, 0.48)',
    light: '#DBEAFE',
  },
  {
    name: 'Emerald',
    fill: '#10B981',
    shadow: '#047857',
    trail: 'rgba(16, 185, 129, 0.48)',
    light: '#D1FAE5',
  },
  {
    name: 'Amber',
    fill: '#F59E0B',
    shadow: '#B45309',
    trail: 'rgba(245, 158, 11, 0.48)',
    light: '#FEF3C7',
  },
  {
    name: 'Violet',
    fill: '#7C3AED',
    shadow: '#5B21B6',
    trail: 'rgba(124, 58, 237, 0.48)',
    light: '#EDE9FE',
  },
  {
    name: 'Teal',
    fill: '#0D9488',
    shadow: '#115E59',
    trail: 'rgba(13, 148, 136, 0.48)',
    light: '#CCFBF1',
  },
  {
    name: 'Tangerine',
    fill: '#EA580C',
    shadow: '#9A3412',
    trail: 'rgba(234, 88, 12, 0.48)',
    light: '#FFEDD5',
  },
  {
    name: 'Indigo',
    fill: '#4F46E5',
    shadow: '#3730A3',
    trail: 'rgba(79, 70, 229, 0.48)',
    light: '#E0E7FF',
  },
];

export function getOverflowColor(index: number): PaletteColor {
  if (index >= 0 && index < CURATED_PALETTE.length) {
    return CURATED_PALETTE[index];
  }
  const hue = Math.round(((index * 137.508) % 360));
  return {
    name: `Color ${index + 1}`,
    fill: `hsl(${hue}, 78%, 52%)`,
    shadow: `hsl(${hue}, 82%, 36%)`,
    trail: `hsla(${hue}, 78%, 52%, 0.48)`,
    light: `hsla(${hue}, 85%, 92%, 1)`,
  };
}

export type SkinId =
  | 'classic'
  | 'origami'
  | 'vortex'
  | 'prism'
  | 'striker'
  | 'royal'
  | 'pulse'
  | 'star';

export interface SkinDef {
  id: SkinId;
  name: string;
}

export const SKINS: SkinDef[] = [
  { id: 'classic', name: 'Classic' },
  { id: 'origami', name: 'Origami' },
  { id: 'vortex', name: 'Vortex' },
  { id: 'prism', name: 'Prism' },
  { id: 'striker', name: 'Striker' },
  { id: 'royal', name: 'Emblem' },
  { id: 'pulse', name: 'Pulse' },
  { id: 'star', name: 'Compass' },
];

export function sanitizeSkinId(raw: unknown): SkinId {
  if (typeof raw === 'string' && SKINS.some((s) => s.id === raw)) {
    return raw as SkinId;
  }
  return 'classic';
}

export interface PlayerInitState {
  id: string;
  slot: number;
  name: string;
  color: PaletteColor;
  skin: SkinId;
  isBot?: boolean;
  x: number;
  y: number;
  angle: number;
  alive: boolean;
  kills: number;
  territoryCount: number;
  trail: number[];
  trailRev: number;
}

export interface PlayerTickState {
  id: string;
  slot: number;
  x: number;
  y: number;
  angle: number;
  alive: boolean;
  kills: number;
  territoryCount: number;
  trailRev: number;
  trail?: number[]; // sent only when trailRev changes
}

export interface LeaderboardEntry {
  id: string;
  slot: number;
  name: string;
  fill: string;
  percent: number;
  kills: number;
}

export interface CaptureEvent {
  slot: number;
  playerId: string;
  cellsGained: number;
  x: number;
  y: number;
}

export interface EliminationInfo {
  victimId: string;
  victimName: string;
  killerId: string | null;
  killerName: string | null;
  reason: 'trail_cut' | 'wall' | 'territory_lost' | 'head_on';
  peakPercent: number;
  kills: number;
  survivalMs: number;
  x: number;
  y: number;
}

export type ClientMessage =
  | { type: 'create_room'; name: string; colorIndex: number; skin?: SkinId }
  | { type: 'join_room'; roomCode: string; name: string; colorIndex: number; skin?: SkinId }
  | { type: 'quick_play'; name: string; colorIndex: number; skin?: SkinId }
  | { type: 'steer'; angle: number }
  | { type: 'respawn' }
  | { type: 'leave_room' }
  | { type: 'ping'; t: number };

export type ServerMessage =
  | {
      type: 'room_joined';
      roomCode: string;
      isPublic: boolean;
      playerId: string;
      slot: number;
      gridSize: number;
      cellSize: number;
      gridRle: number[];
      players: PlayerInitState[];
    }
  | {
      type: 'state';
      tick: number;
      serverTime: number;
      players: PlayerTickState[];
      leaderboard: LeaderboardEntry[];
      totalPlayers: number;
    }
  | {
      type: 'grid_delta';
      runs: number[]; // triplets: [startIdx, count, slot, ...]
      captures: CaptureEvent[];
    }
  | {
      type: 'player_joined';
      player: PlayerInitState;
    }
  | {
      type: 'player_left';
      playerId: string;
      slot: number;
    }
  | {
      type: 'player_eliminated';
      info: EliminationInfo;
    }
  | {
      type: 'room_reset';
      winnerId: string;
      winnerName: string;
      winnerFill: string;
      gridRle: number[];
    }
  | {
      type: 'error';
      message: string;
    }
  | {
      type: 'pong';
      t: number;
    };

export function encodeGridRle(grid: Uint8Array): number[] {
  const runs: number[] = [];
  if (grid.length === 0) return runs;
  let current = grid[0];
  let count = 1;
  for (let i = 1; i < grid.length; i++) {
    if (grid[i] === current) {
      count++;
    } else {
      runs.push(current, count);
      current = grid[i];
      count = 1;
    }
  }
  runs.push(current, count);
  return runs;
}

export function decodeGridRle(runs: number[], target: Uint8Array): void {
  let idx = 0;
  for (let i = 0; i < runs.length; i += 2) {
    const val = runs[i];
    const count = runs[i + 1];
    target.fill(val, idx, idx + count);
    idx += count;
  }
}
