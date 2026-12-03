import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Crown,
  LogOut,
  Plus,
  RotateCcw,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { GameCanvas, GameWorldHandle } from './client/GameCanvas';
import { LobbyBackground } from './client/LobbyBackground';
import { SkinPreview } from './client/SkinPreview';
import { soundEngine } from './client/sound';
import {
  CURATED_PALETTE,
  ClientMessage,
  EliminationInfo,
  GRID_SIZE,
  LeaderboardEntry,
  SKINS,
  ServerMessage,
  SkinId,
  decodeGridRle,
  sanitizeSkinId,
} from './shared/protocol';

type ScreenState = 'LOBBY' | 'PLAYING';

interface FeedEvent {
  id: string;
  text: string;
}

function getInitialRoomFromUrl(): string {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams(window.location.search);
  const code = params.get('room');
  return code ? code.trim().toUpperCase().slice(0, 8) : '';
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

export default function App() {
  const [screen, setScreen] = useState<ScreenState>('LOBBY');
  const [playerName, setPlayerName] = useState<string>(() => {
    try {
      return localStorage.getItem('foldio_name') || '';
    } catch {
      return '';
    }
  });
  const [selectedColor, setSelectedColor] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('foldio_color'));
      return Number.isInteger(saved) && saved >= 0 && saved < CURATED_PALETTE.length
        ? saved
        : 0;
    } catch {
      return 0;
    }
  });
  const [selectedSkin, setSelectedSkin] = useState<SkinId>(() => {
    try {
      return sanitizeSkinId(localStorage.getItem('foldio_skin'));
    } catch {
      return 'classic';
    }
  });
  const [joinCode, setJoinCode] = useState<string>(getInitialRoomFromUrl);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<boolean>(false);

  // Active game state
  const [roomCode, setRoomCode] = useState<string>('');
  const [isPublicRoom, setIsPublicRoom] = useState<boolean>(false);
  const [localPlayerId, setLocalPlayerId] = useState<string | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [totalPlayers, setTotalPlayers] = useState<number>(1);
  const [myKills, setMyKills] = useState<number>(0);
  const [myPercent, setMyPercent] = useState<number>(0);
  const [eliminatedInfo, setEliminatedInfo] = useState<EliminationInfo | null>(null);
  const [victoryBanner, setVictoryBanner] = useState<{ name: string; fill: string } | null>(null);
  const [feedEvents, setFeedEvents] = useState<FeedEvent[]>([]);
  const [copiedInvite, setCopiedInvite] = useState<boolean>(false);
  const [muted, setMuted] = useState<boolean>(false);
  const [disconnected, setDisconnected] = useState<boolean>(false);

  const wsRef = useRef<WebSocket | null>(null);
  const worldRef = useRef<GameWorldHandle | null>(null);
  const minimapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const localPlayerIdRef = useRef<string | null>(null);
  const screenRef = useRef<ScreenState>('LOBBY');
  const intentionalCloseRef = useRef<boolean>(false);
  const joinTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastJoinRequestRef = useRef<ClientMessage | null>(null);
  const pendingRoomJoinRef = useRef<Extract<ServerMessage, { type: 'room_joined' }> | null>(null);
  const pendingMessagesRef = useRef<ServerMessage[]>([]);

  localPlayerIdRef.current = localPlayerId;
  screenRef.current = screen;

  const pushFeedEvent = useCallback((text: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setFeedEvents((prev) => [...prev.slice(-2), { id, text }]);
    setTimeout(() => {
      setFeedEvents((prev) => prev.filter((item) => item.id !== id));
    }, 3500);
  }, []);

  const clearJoinTimeout = useCallback(() => {
    if (joinTimeoutRef.current !== null) {
      clearTimeout(joinTimeoutRef.current);
      joinTimeoutRef.current = null;
    }
  }, []);

  const applyServerMessage = useCallback(
    (msg: ServerMessage) => {
      switch (msg.type) {
        case 'state': {
          const leaderId = msg.leaderboard.length > 0 ? msg.leaderboard[0].id : null;
          worldRef.current?.applyTickState(msg.players, leaderId);
          setLeaderboard(msg.leaderboard);
          setTotalPlayers(msg.totalPlayers);

          const myId = localPlayerIdRef.current;
          if (myId) {
            const me = msg.players.find((p) => p.id === myId);
            if (me) {
              setMyKills(me.kills);
              setMyPercent(
                Math.round((me.territoryCount / (GRID_SIZE * GRID_SIZE)) * 1000) / 10
              );
            }
          }
          break;
        }

        case 'grid_delta': {
          if (worldRef.current && localPlayerIdRef.current) {
            worldRef.current.applyGridDelta(
              msg.runs,
              msg.captures,
              localPlayerIdRef.current
            );
          }
          break;
        }

        case 'player_joined': {
          worldRef.current?.addPlayer(msg.player);
          pushFeedEvent(`${msg.player.name} joined the arena`);
          break;
        }

        case 'player_left': {
          worldRef.current?.removePlayer(msg.playerId, msg.slot);
          break;
        }

        case 'player_eliminated': {
          const info = msg.info;
          worldRef.current?.spawnEliminationBurst(info.x, info.y, info.victimId);
          const myId = localPlayerIdRef.current;
          if (info.victimId === myId) {
            setEliminatedInfo(info);
            soundEngine.playEliminated();
          } else if (info.killerId === myId) {
            soundEngine.playKill();
            pushFeedEvent(`You eliminated ${info.victimName}`);
          } else if (info.killerName) {
            pushFeedEvent(`${info.killerName} eliminated ${info.victimName}`);
          }
          break;
        }

        case 'room_reset': {
          if (worldRef.current) {
            const grid = new Uint8Array(GRID_SIZE * GRID_SIZE);
            decodeGridRle(msg.gridRle, grid);
            worldRef.current.resetBoard(grid);
          }
          setVictoryBanner({ name: msg.winnerName, fill: msg.winnerFill });
          setTimeout(() => setVictoryBanner(null), 4000);
          break;
        }
      }
    },
    [pushFeedEvent]
  );

  const connectAndSend = useCallback(
    (initialMsg: ClientMessage) => {
      clearJoinTimeout();
      setErrorMsg(null);
      setConnecting(true);
      setDisconnected(false);
      lastJoinRequestRef.current = initialMsg;
      pendingMessagesRef.current = [];
      pendingRoomJoinRef.current = null;

      const trimmedName = playerName.trim().slice(0, 16) || 'Player';
      try {
        localStorage.setItem('foldio_name', trimmedName);
        localStorage.setItem('foldio_color', String(selectedColor));
        localStorage.setItem('foldio_skin', selectedSkin);
      } catch {
        // ignore storage errors
      }

      const existing = wsRef.current;
      if (existing) {
        wsRef.current = null;
        intentionalCloseRef.current = true;
        try {
          existing.close();
        } catch {
          // ignore close errors
        }
      }

      intentionalCloseRef.current = false;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      joinTimeoutRef.current = setTimeout(() => {
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        intentionalCloseRef.current = true;
        try {
          ws.close();
        } catch {
          // ignore close errors
        }
        setConnecting(false);
        setErrorMsg('Connection timed out. Please try again.');
      }, 7000);

      ws.onopen = () => {
        if (wsRef.current !== ws) return;
        ws.send(JSON.stringify(initialMsg));
      };

      ws.onmessage = (event) => {
        if (wsRef.current !== ws) return;
        let msg: ServerMessage;
        try {
          msg = JSON.parse(event.data) as ServerMessage;
        } catch {
          return;
        }

        if (msg.type === 'room_joined') {
          clearJoinTimeout();
          setConnecting(false);
          setDisconnected(false);
          setErrorMsg(null);
          setRoomCode(msg.roomCode);
          setIsPublicRoom(msg.isPublic);
          setLocalPlayerId(msg.playerId);
          localPlayerIdRef.current = msg.playerId;
          setEliminatedInfo(null);
          setVictoryBanner(null);
          setMyKills(0);
          setTotalPlayers(msg.players.length);

          const me = msg.players.find((p) => p.id === msg.playerId);
          if (me) {
            setMyPercent(
              Math.round((me.territoryCount / (GRID_SIZE * GRID_SIZE)) * 1000) / 10
            );
          }

          if (!msg.isPublic) {
            const url = new URL(window.location.href);
            url.searchParams.set('room', msg.roomCode);
            window.history.replaceState({}, '', url.toString());
          }

          pendingMessagesRef.current = [];
          pendingRoomJoinRef.current = msg;
          setScreen('PLAYING');

          if (worldRef.current) {
            const grid = new Uint8Array(GRID_SIZE * GRID_SIZE);
            decodeGridRle(msg.gridRle, grid);
            worldRef.current.initBoard(grid, msg.players, msg.playerId);
            pendingRoomJoinRef.current = null;
          }
          soundEngine.playSpawn();
          return;
        }

        if (msg.type === 'error') {
          clearJoinTimeout();
          setConnecting(false);
          setErrorMsg(msg.message);
          return;
        }

        if (pendingRoomJoinRef.current !== null) {
          pendingMessagesRef.current.push(msg);
          return;
        }

        applyServerMessage(msg);
      };

      ws.onerror = () => {
        if (wsRef.current !== ws) return;
        clearJoinTimeout();
        setConnecting(false);
        if (screenRef.current === 'PLAYING') {
          setDisconnected(true);
        } else {
          setErrorMsg('Connection error. Please try again.');
        }
      };

      ws.onclose = () => {
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        clearJoinTimeout();
        setConnecting(false);
        if (intentionalCloseRef.current) {
          intentionalCloseRef.current = false;
          return;
        }
        if (screenRef.current === 'PLAYING') {
          setDisconnected(true);
        } else {
          setErrorMsg((prev) => prev || 'Connection closed. Please try again.');
        }
      };
    },
    [applyServerMessage, clearJoinTimeout, playerName, selectedColor, selectedSkin]
  );

  // Initialize board if GameCanvas mounted right after room_joined state transition
  useEffect(() => {
    if (screen === 'PLAYING' && pendingRoomJoinRef.current && worldRef.current) {
      const msg = pendingRoomJoinRef.current;
      const grid = new Uint8Array(GRID_SIZE * GRID_SIZE);
      decodeGridRle(msg.gridRle, grid);
      worldRef.current.initBoard(grid, msg.players, msg.playerId);
      pendingRoomJoinRef.current = null;

      if (pendingMessagesRef.current.length > 0) {
        const queued = pendingMessagesRef.current;
        pendingMessagesRef.current = [];
        for (const qMsg of queued) {
          applyServerMessage(qMsg);
        }
      }
    }
  }, [applyServerMessage, screen]);

  // Cleanup WebSocket and timers on unmount
  useEffect(() => {
    return () => {
      clearJoinTimeout();
      if (wsRef.current) {
        intentionalCloseRef.current = true;
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [clearJoinTimeout]);

  const handleCreateRoom = (e: React.FormEvent) => {
    e.preventDefault();
    if (connecting) return;
    const cleanName = playerName.trim().slice(0, 16) || 'Player';
    connectAndSend({
      type: 'create_room',
      name: cleanName,
      colorIndex: selectedColor,
      skin: selectedSkin,
    });
  };

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    if (connecting) return;
    const cleanCode = joinCode.trim().toUpperCase();
    if (!cleanCode) {
      setErrorMsg('Enter a room code to join.');
      return;
    }
    const cleanName = playerName.trim().slice(0, 16) || 'Player';
    connectAndSend({
      type: 'join_room',
      roomCode: cleanCode,
      name: cleanName,
      colorIndex: selectedColor,
      skin: selectedSkin,
    });
  };

  const handleQuickPlay = () => {
    if (connecting) return;
    const cleanName = playerName.trim().slice(0, 16) || 'Player';
    connectAndSend({
      type: 'quick_play',
      name: cleanName,
      colorIndex: selectedColor,
      skin: selectedSkin,
    });
  };

  const handleSteer = useCallback((angle: number) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'steer', angle }));
    }
  }, []);

  const handleLocalCapture = useCallback((cellsGained: number) => {
    soundEngine.playCapture(cellsGained);
  }, []);

  const handleRespawn = () => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      setEliminatedInfo(null);
      ws.send(JSON.stringify({ type: 'respawn' }));
      soundEngine.playSpawn();
    } else {
      setDisconnected(true);
    }
  };

  const handleLeaveRoom = () => {
    clearJoinTimeout();
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      intentionalCloseRef.current = true;
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'leave_room' }));
        }
        ws.close();
      } catch {
        // ignore close errors
      }
    }
    pendingMessagesRef.current = [];
    pendingRoomJoinRef.current = null;
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());
    setConnecting(false);
    setDisconnected(false);
    setScreen('LOBBY');
    setEliminatedInfo(null);
    setLeaderboard([]);
    setFeedEvents([]);
    setLocalPlayerId(null);
  };

  const handleReconnect = () => {
    const cleanName = playerName.trim().slice(0, 16) || 'Player';
    if (isPublicRoom) {
      connectAndSend({
        type: 'quick_play',
        name: cleanName,
        colorIndex: selectedColor,
        skin: selectedSkin,
      });
    } else if (roomCode) {
      connectAndSend({
        type: 'join_room',
        roomCode,
        name: cleanName,
        colorIndex: selectedColor,
        skin: selectedSkin,
      });
    } else if (lastJoinRequestRef.current) {
      connectAndSend(lastJoinRequestRef.current);
    } else {
      handleLeaveRoom();
    }
  };

  const handleCopyInvite = async () => {
    const url = new URL(window.location.href);
    url.searchParams.set('room', roomCode);
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      // Fallback if clipboard API restricted
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    }
  };

  const toggleMute = () => {
    const next = !muted;
    soundEngine.muted = next;
    setMuted(next);
  };

  // Compute top 5 leaderboard + local player rank if outside top 5
  const { topEntries, myRankOutsideTop } = useMemo(() => {
    const top = leaderboard.slice(0, 5);
    const myIdx = leaderboard.findIndex((entry) => entry.id === localPlayerId);
    const outside =
      myIdx >= 5 ? { rank: myIdx + 1, entry: leaderboard[myIdx] } : null;
    return { topEntries: top, myRankOutsideTop: outside };
  }, [leaderboard, localPlayerId]);

  if (screen === 'LOBBY') {
    const hasInviteCode = joinCode.trim().length > 0;

    return (
      <div className="relative flex min-h-full w-full items-center justify-center p-4 sm:p-6">
        <LobbyBackground />

        <main className="relative z-10 w-full max-w-[480px] rounded-2xl border border-slate-200/90 bg-white/95 p-6 shadow-md shadow-slate-900/5 backdrop-blur-md sm:p-7">
          <div className="mb-5 flex items-center justify-between gap-4">
            <div>
              <h1
                className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl"
                style={{ fontFamily: 'var(--font-display)', textWrap: 'balance' }}
              >
                Fold.io
              </h1>
              <p className="mt-1 text-sm text-slate-600">
                Capture territory and outmaneuver friends.
              </p>
            </div>
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-slate-200/80 bg-slate-50/80">
              <SkinPreview
                skin={selectedSkin}
                color={CURATED_PALETTE[selectedColor]}
                size={46}
                animate
              />
            </div>
          </div>

          <form onSubmit={hasInviteCode ? handleJoinRoom : handleCreateRoom} className="space-y-4">
            <div>
              <label
                htmlFor="player-name"
                className="block text-sm font-semibold text-slate-800"
              >
                Display name
              </label>
              <input
                id="player-name"
                type="text"
                maxLength={16}
                autoFocus
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                placeholder="Enter your name"
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-base font-medium text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/20"
              />
            </div>

            <div>
              <span className="block text-sm font-semibold text-slate-800">
                Territory color
              </span>
              <div className="mt-1.5 grid grid-cols-8 gap-2">
                {CURATED_PALETTE.map((swatch, idx) => {
                  const active = selectedColor === idx;
                  return (
                    <button
                      key={swatch.name}
                      type="button"
                      aria-label={`Select ${swatch.name}`}
                      title={swatch.name}
                      onClick={() => setSelectedColor(idx)}
                      className={`group relative flex h-9 w-full items-center justify-center rounded-lg transition-transform duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
                        active ? 'scale-105 ring-2 ring-slate-900 ring-offset-2' : 'hover:scale-105'
                      }`}
                      style={{ backgroundColor: swatch.fill }}
                    >
                      {active && <Check className="h-4 w-4 text-white stroke-[3]" />}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <span className="block text-sm font-semibold text-slate-800">
                Glider skin
              </span>
              <div className="mt-1.5 grid grid-cols-4 gap-2">
                {SKINS.map((skin) => {
                  const active = selectedSkin === skin.id;
                  return (
                    <button
                      key={skin.id}
                      type="button"
                      onClick={() => setSelectedSkin(skin.id)}
                      className={`flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2 text-[11px] font-medium transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                        active
                          ? 'border-slate-900 bg-slate-900 text-white shadow-sm'
                          : 'border-slate-200 bg-slate-50/70 text-slate-700 hover:border-slate-300 hover:bg-slate-100/80'
                      }`}
                    >
                      <SkinPreview
                        skin={skin.id}
                        color={CURATED_PALETTE[selectedColor]}
                        size={30}
                      />
                      <span className="whitespace-nowrap">{skin.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-medium text-rose-700"
              >
                {errorMsg}
              </div>
            )}

            <div className="space-y-3 pt-1">
              <div className="flex gap-2.5">
                <input
                  type="text"
                  maxLength={8}
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                  placeholder="Room code"
                  aria-label="Room code"
                  className="w-36 shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-center font-mono text-sm font-semibold tracking-wider text-slate-900 uppercase placeholder:font-sans placeholder:tracking-normal placeholder:font-normal placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
                <button
                  type="button"
                  disabled={connecting}
                  onClick={handleJoinRoom}
                  className={`flex-1 whitespace-nowrap rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    hasInviteCode
                      ? 'bg-blue-600 text-white hover:bg-blue-700'
                      : 'border border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                  } disabled:opacity-60`}
                >
                  {connecting && hasInviteCode ? 'Joining...' : 'Join Room'}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={connecting}
                  onClick={handleCreateRoom}
                  className={`flex items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    !hasInviteCode
                      ? 'bg-blue-600 text-white hover:bg-blue-700'
                      : 'border border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                  } disabled:opacity-60`}
                >
                  <Plus className="h-4 w-4 shrink-0" />
                  <span>Create Room</span>
                </button>

                <button
                  type="button"
                  disabled={connecting}
                  onClick={handleQuickPlay}
                  className="flex items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 disabled:opacity-60"
                >
                  <Users className="h-4 w-4 shrink-0" />
                  <span>Public Arena</span>
                </button>
              </div>
            </div>
          </form>

          <div className="mt-6 flex items-center justify-between border-t border-slate-100 pt-4 text-xs text-slate-500">
            <span>Mouse, touch, or WASD to steer</span>
            <span aria-hidden="true">·</span>
            <span>Real-time multiplayer</span>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full overflow-hidden bg-slate-100 select-none">
      {/* Main 60-144 FPS Canvas */}
      <GameCanvas
        worldRef={worldRef}
        minimapCanvasRef={minimapCanvasRef}
        localPlayerId={localPlayerId}
        onSteer={handleSteer}
        onLocalCapture={handleLocalCapture}
      />

      {/* Top-Left Leaderboard */}
      <aside
        aria-label="Leaderboard"
        className="pointer-events-auto absolute top-4 left-4 z-20 w-56 rounded-xl border border-slate-200/80 bg-white/92 p-3 shadow-md shadow-slate-900/5 backdrop-blur-md sm:w-64 sm:p-3.5"
      >
        <div className="mb-2 flex items-baseline justify-between">
          <h2
            className="text-sm font-bold tracking-tight text-slate-900"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            Leaderboard
          </h2>
          <span className="tabular-nums text-xs text-slate-500">
            {totalPlayers} {totalPlayers === 1 ? 'player' : 'players'}
          </span>
        </div>

        <div className="space-y-1">
          {topEntries.length === 0 ? (
            <p className="py-1 text-xs text-slate-500">Waiting for players...</p>
          ) : (
            topEntries.map((entry, idx) => {
              const isMe = entry.id === localPlayerId;
              return (
                <div
                  key={entry.id}
                  className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs ${
                    isMe ? 'bg-slate-900 text-white font-semibold' : 'text-slate-700'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`tabular-nums w-4 text-right font-mono text-[11px] ${
                        isMe ? 'text-slate-300' : 'text-slate-400'
                      }`}
                    >
                      {idx === 0 ? (
                        <Crown className="inline h-3.5 w-3.5 text-amber-500" />
                      ) : (
                        `${idx + 1}.`
                      )}
                    </span>
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-sm"
                      style={{ backgroundColor: entry.fill }}
                    />
                    <span className="truncate">{entry.name}</span>
                  </div>
                  <span className="tabular-nums shrink-0 font-mono text-[11px] font-semibold">
                    {entry.percent.toFixed(1)}%
                  </span>
                </div>
              );
            })
          )}

          {myRankOutsideTop && (
            <>
              <div className="my-1 border-t border-slate-200/80" />
              <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-900 px-2 py-1 text-xs font-semibold text-white">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="tabular-nums w-4 text-right font-mono text-[11px] text-slate-300">
                    {myRankOutsideTop.rank}.
                  </span>
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{ backgroundColor: myRankOutsideTop.entry.fill }}
                  />
                  <span className="truncate">{myRankOutsideTop.entry.name}</span>
                </div>
                <span className="tabular-nums shrink-0 font-mono text-[11px] font-semibold">
                  {myRankOutsideTop.entry.percent.toFixed(1)}%
                </span>
              </div>
            </>
          )}
        </div>
      </aside>

      {/* Top-Right Room Controls & Invite Link */}
      <div className="pointer-events-auto absolute top-4 right-4 z-20 flex items-center gap-2 rounded-xl border border-slate-200/80 bg-white/92 px-3 py-2 shadow-md shadow-slate-900/5 backdrop-blur-md">
        <div className="hidden items-center gap-1.5 text-xs text-slate-600 sm:flex">
          <span>{isPublicRoom ? 'Arena' : 'Room'}</span>
          <span className="font-mono font-semibold text-slate-900">{roomCode}</span>
        </div>

        <button
          type="button"
          onClick={handleCopyInvite}
          className="flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
        >
          {copiedInvite ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-600" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Invite</span>
              <span className="font-mono sm:hidden">{roomCode}</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={toggleMute}
          aria-label={muted ? 'Unmute sound' : 'Mute sound'}
          title={muted ? 'Unmute sound' : 'Mute sound'}
          className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
        >
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        </button>

        <button
          type="button"
          onClick={handleLeaveRoom}
          aria-label="Leave room"
          title="Leave room"
          className="flex h-7 items-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs font-semibold text-slate-600 transition-colors hover:bg-rose-50 hover:text-rose-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-600"
        >
          <LogOut className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Leave</span>
        </button>
      </div>

      {/* Transient Top-Center Feed / Victory Banner */}
      <div className="pointer-events-none absolute top-4 left-1/2 z-20 flex -translate-x-1/2 flex-col items-center gap-1.5">
        {victoryBanner && (
          <div className="rounded-xl border border-amber-200 bg-white/95 px-4 py-2 text-sm font-semibold text-slate-900 shadow-sm backdrop-blur-md">
            <span style={{ color: victoryBanner.fill }}>{victoryBanner.name}</span> conquered the arena! Starting fresh round.
          </div>
        )}
        {feedEvents.map((ev) => (
          <div
            key={ev.id}
            className="rounded-lg border border-slate-200/80 bg-white/88 px-3 py-1 text-xs font-medium text-slate-700 shadow-sm backdrop-blur-md"
          >
            {ev.text}
          </div>
        ))}
      </div>

      {/* Bottom-Left Personal Telemetry */}
      <div className="pointer-events-none absolute bottom-4 left-4 z-20 flex items-center gap-3 rounded-xl border border-slate-200/80 bg-white/92 px-3.5 py-2 text-xs shadow-md shadow-slate-900/5 backdrop-blur-md">
        <div className="flex items-baseline gap-1.5">
          <span className="text-slate-500">Territory</span>
          <span className="tabular-nums font-mono text-sm font-semibold text-slate-900">
            {myPercent.toFixed(1)}%
          </span>
        </div>
        <span className="text-slate-300" aria-hidden="true">
          ·
        </span>
        <div className="flex items-baseline gap-1.5">
          <span className="text-slate-500">Eliminations</span>
          <span className="tabular-nums font-mono text-sm font-semibold text-slate-900">
            {myKills}
          </span>
        </div>
      </div>

      {/* Bottom-Right Minimap */}
      <div
        aria-label="Arena minimap"
        className="pointer-events-none absolute right-4 bottom-4 z-20 rounded-xl border border-slate-200/80 bg-white/92 p-2 shadow-md shadow-slate-900/5 backdrop-blur-md"
      >
        <canvas
          ref={minimapCanvasRef}
          width={152}
          height={152}
          className="block h-[116px] w-[116px] rounded-lg border border-slate-200/80 bg-slate-50 sm:h-[152px] sm:w-[152px]"
        />
      </div>

      {/* Elimination Modal */}
      {eliminatedInfo && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-lg">
            <h2
              className="text-2xl font-bold tracking-tight text-slate-900"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Eliminated
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              {eliminatedInfo.reason === 'wall'
                ? 'You collided with the arena boundary.'
                : eliminatedInfo.reason === 'territory_lost'
                ? 'Your entire territory was captured.'
                : eliminatedInfo.killerName
                ? `${eliminatedInfo.killerName} intercepted you.`
                : 'You were knocked out of the round.'}
            </p>

            <div className="mt-5 grid grid-cols-3 gap-3 border-y border-slate-100 py-4 text-center">
              <div>
                <div className="text-xs text-slate-500">Peak Area</div>
                <div className="tabular-nums mt-0.5 font-mono text-lg font-semibold text-slate-900">
                  {eliminatedInfo.peakPercent.toFixed(1)}%
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Eliminations</div>
                <div className="tabular-nums mt-0.5 font-mono text-lg font-semibold text-slate-900">
                  {eliminatedInfo.kills}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Survived</div>
                <div className="tabular-nums mt-0.5 font-mono text-lg font-semibold text-slate-900">
                  {formatDuration(eliminatedInfo.survivalMs)}
                </div>
              </div>
            </div>

            <div className="mt-5 flex gap-2.5">
              <button
                type="button"
                onClick={handleLeaveRoom}
                className="flex-1 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
              >
                Lobby
              </button>
              <button
                type="button"
                autoFocus
                onClick={handleRespawn}
                className="flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <RotateCcw className="h-4 w-4 shrink-0" />
                <span>Play Again</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Connection Lost Modal */}
      {disconnected && (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-lg">
            <h2
              className="text-2xl font-bold tracking-tight text-slate-900"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Connection Lost
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Your connection to the arena was interrupted.
            </p>
            {errorMsg && (
              <div
                role="alert"
                className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700"
              >
                {errorMsg}
              </div>
            )}
            <div className="mt-5 flex gap-2.5">
              <button
                type="button"
                onClick={handleLeaveRoom}
                className="flex-1 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
              >
                Lobby
              </button>
              <button
                type="button"
                disabled={connecting}
                onClick={handleReconnect}
                className="flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-60"
              >
                <RotateCcw className="h-4 w-4 shrink-0" />
                <span>{connecting ? 'Rejoining...' : 'Reconnect'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
