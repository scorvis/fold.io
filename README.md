# Fold.io

A real-time concurrent multiplayer territory-capture arcade game built with React, TypeScript, Express, WebSockets, and HTML5 Canvas 2D.

## Features

- **Concurrent Multiplayer Rooms**: Create a private room with a 6-character code and shareable `?room=CODE` invite link, join an existing room by code, or jump straight into the **Public Arena** populated with live WebSocket players and 10 autonomous AI bots.
- **Smooth Territory & Movement**: Server-authoritative 30Hz simulation paired with 60–144 FPS client interpolation, curved Marching-Squares territory contours, extruded 3D paper depth, soft ambient shadows, and solid loop-closure gap smoothing.
- **Customization**: Choose your display name, 8 curated territory colors (with automatic overflow hues in crowded arenas), and 8 animated vector glider skins (`Classic`, `Origami`, `Vortex`, `Prism`, `Striker`, `Emblem`, `Pulse`, `Compass`).
- **Focused HUD**: Top-left live leaderboard, bottom-right live minimap with viewport indicator, top-right room/invite/sound controls, bottom-left territory percentage and elimination count, and instant Play Again respawn.

## Controls

- **Mouse / Trackpad**: Move cursor relative to the center of the screen to steer smoothly.
- **Keyboard**: `W A S D` or Arrow keys (`↑ ↓ ← →`) for 8-directional steering.
- **Touch**: Touch and drag anywhere on the screen to steer with the virtual joystick.

## Tech Stack

- **Frontend**: React 19, Vite, Tailwind CSS v4, HTML5 Canvas 2D, Web Audio API (`sound.ts`)
- **Backend**: Node.js (v22+ native TypeScript), Express 4, `ws` WebSocket server
- **Shared Protocol**: Typed client/server messages and RLE grid encoding in `src/shared/protocol.ts`

## Getting Started

```bash
# Install dependencies
npm install

# Run development server (Express + WebSockets + Vite middleware on port 3000)
npm run dev

# Type-check
npm run lint

# Build production bundle
npm run build

# Run production server (serves dist/ + WebSockets on PORT=3000)
NODE_ENV=production npm start
```
