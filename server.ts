import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { randomUUID } from 'crypto';
import { RoomManager } from './src/server/gameEngine.ts';
import { type ClientMessage, TICK_RATE, sanitizeSkinId } from './src/shared/protocol.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Player';
  const cleaned = raw.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 16);
  return cleaned.length > 0 ? cleaned : 'Player';
}

function sanitizeColorIndex(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > 64) {
    return 0;
  }
  return raw;
}

async function startServer() {
  const app = express();
  app.use(express.json());

  const roomManager = new RoomManager();

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, ...roomManager.getStats() });
  });

  app.get('/api/rooms/:code', (req, res) => {
    const code = String(req.params.code || '').trim().toUpperCase();
    const room = roomManager.rooms.get(code);
    if (!room) {
      res.status(404).json({ exists: false });
      return;
    }
    res.json({ exists: true, code: room.code, players: room.players.size });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws: WebSocket) => {
    const playerId = randomUUID();

    ws.on('message', (rawData) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(rawData.toString()) as ClientMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      switch (msg.type) {
        case 'ping': {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'pong', t: msg.t }));
          }
          break;
        }
        case 'create_room': {
          const name = sanitizeName(msg.name);
          const colorIndex = sanitizeColorIndex(msg.colorIndex);
          const skin = sanitizeSkinId(msg.skin);
          const room = roomManager.createPrivateRoom();
          const ok = roomManager.attachPlayerToRoom(room, playerId, name, colorIndex, skin, ws);
          if (!ok && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', message: 'Unable to create room.' }));
          }
          break;
        }
        case 'join_room': {
          const name = sanitizeName(msg.name);
          const colorIndex = sanitizeColorIndex(msg.colorIndex);
          const skin = sanitizeSkinId(msg.skin);
          const code = typeof msg.roomCode === 'string' ? msg.roomCode.trim().toUpperCase() : '';
          if (!code) {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'error', message: 'Enter a valid room code.' }));
            }
            return;
          }
          const joined = roomManager.joinRoom(code, playerId, name, colorIndex, skin, ws);
          if (!joined && ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: 'error',
                message: `Room "${code}" was not found or is full.`,
              })
            );
          }
          break;
        }
        case 'quick_play': {
          const name = sanitizeName(msg.name);
          const colorIndex = sanitizeColorIndex(msg.colorIndex);
          const skin = sanitizeSkinId(msg.skin);
          const room = roomManager.getOrCreatePublicRoom();
          const ok = roomManager.attachPlayerToRoom(room, playerId, name, colorIndex, skin, ws);
          if (!ok && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', message: 'Arena is full. Try again.' }));
          }
          break;
        }
        case 'steer': {
          const room = roomManager.getPlayerRoom(playerId);
          if (room && typeof msg.angle === 'number' && Number.isFinite(msg.angle)) {
            room.setSteer(playerId, msg.angle);
          }
          break;
        }
        case 'respawn': {
          const room = roomManager.getPlayerRoom(playerId);
          if (room) {
            room.respawnPlayer(playerId);
          }
          break;
        }
        case 'leave_room': {
          roomManager.leaveRoom(playerId);
          break;
        }
      }
    });

    ws.on('close', () => {
      roomManager.leaveRoom(playerId);
    });

    ws.on('error', () => {
      roomManager.leaveRoom(playerId);
    });
  });

  // Authoritative fixed-rate simulation loop
  const tickIntervalMs = Math.round(1000 / TICK_RATE);
  setInterval(() => {
    roomManager.tickAll();
  }, tickIntervalMs);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Fold.io server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
