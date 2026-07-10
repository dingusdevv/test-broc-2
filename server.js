const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { Game, makeId } = require('./game');

// Simple shared "server password" for the in-client debug panel. Override
// with an env var in production; this is a low-stakes party-game toggle,
// not a real auth system.
const DEBUG_PASSWORD = process.env.UNO_DEBUG_PASSWORD || 'uno-debug';

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// roomCode -> { code, hostId, players: [{id,name,socketId,connected}], game: Game|null, options }
const rooms = new Map();

function genRoomCode() {
  let code;
  do {
    code = Math.random().toString(36).slice(2, 6).toUpperCase();
  } while (rooms.has(code));
  return code;
}

function publicLobby(room) {
  return {
    roomCode: room.code,
    hostId: room.hostId,
    started: !!room.game,
    options: room.options,
    players: room.players.map(p => ({ id: p.id, name: p.name, connected: p.connected })),
  };
}

function broadcastLobby(room) {
  io.to(room.code).emit('room_update', publicLobby(room));
}

function broadcastGameState(room) {
  if (!room.game) return;
  for (const p of room.players) {
    if (!p.socketId) continue;
    io.to(p.socketId).emit('game_state', room.game.viewFor(p.id, { debug: !!p.debug }));
  }
}

io.on('connection', (socket) => {
  let currentRoomCode = null;
  let currentPlayerId = null;

  socket.on('create_room', ({ name, options }, ack) => {
    try {
      const code = genRoomCode();
      const playerId = makeId('p');
      const room = {
        code,
        hostId: playerId,
        players: [{ id: playerId, name: (name || 'Player').slice(0, 20), socketId: socket.id, connected: true }],
        game: null,
        options: {
          extendedDeck: !!(options && options.extendedDeck),
          extraWild: (options && options.extraWild) || 'swap',
          targetScore: (options && Number(options.targetScore)) || 500,
        },
      };
      rooms.set(code, room);
      socket.join(code);
      currentRoomCode = code;
      currentPlayerId = playerId;
      ack && ack({ ok: true, roomCode: code, playerId });
      broadcastLobby(room);
    } catch (e) {
      ack && ack({ ok: false, error: 'Failed to create room.' });
    }
  });

  socket.on('join_room', ({ name, roomCode }, ack) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return ack && ack({ ok: false, error: 'Room not found.' });
    if (room.game) return ack && ack({ ok: false, error: 'Game already in progress.' });
    if (room.players.length >= 10) return ack && ack({ ok: false, error: 'Room is full (max 10).' });

    const playerId = makeId('p');
    room.players.push({ id: playerId, name: (name || 'Player').slice(0, 20), socketId: socket.id, connected: true });
    socket.join(code);
    currentRoomCode = code;
    currentPlayerId = playerId;
    ack && ack({ ok: true, roomCode: code, playerId });
    broadcastLobby(room);
  });

  socket.on('rejoin_room', ({ roomCode, playerId }, ack) => {
    const code = (roomCode || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return ack && ack({ ok: false, error: 'Room not found.' });
    const player = room.players.find(p => p.id === playerId);
    if (!player) return ack && ack({ ok: false, error: 'Player not found in room.' });
    player.socketId = socket.id;
    player.connected = true;
    if (room.game) {
      const gp = room.game.getPlayer(playerId);
      if (gp) gp.connected = true;
    }
    socket.join(code);
    currentRoomCode = code;
    currentPlayerId = playerId;
    ack && ack({ ok: true, roomCode: code, playerId, started: !!room.game });
    broadcastLobby(room);
    broadcastGameState(room);
  });

  socket.on('start_game', ({ options } = {}, ack) => {
    const room = rooms.get(currentRoomCode);
    if (!room) return ack && ack({ ok: false, error: 'Room not found.' });
    if (room.hostId !== currentPlayerId) return ack && ack({ ok: false, error: 'Only the host can start the game.' });
    if (room.players.length < 2) return ack && ack({ ok: false, error: 'Need at least 2 players.' });
    if (options) {
      room.options.extendedDeck = !!options.extendedDeck;
      room.options.extraWild = options.extraWild || room.options.extraWild;
      room.options.targetScore = Number(options.targetScore) || room.options.targetScore;
    }
    room.game = new Game(room.code, room.players, room.options);
    ack && ack({ ok: true });
    broadcastLobby(room);
    broadcastGameState(room);
  });

  function withRoomAndGame(fn) {
    const room = rooms.get(currentRoomCode);
    if (!room || !room.game) return;
    fn(room, room.game);
  }

  socket.on('play_card', (payload, ack) => {
    withRoomAndGame((room, game) => {
      const res = game.playCard({ playerId: currentPlayerId, ...payload });
      ack && ack(res);
      broadcastGameState(room);
    });
  });

  socket.on('respond_wd4', (payload, ack) => {
    withRoomAndGame((room, game) => {
      const res = game.respondToWD4({ playerId: currentPlayerId, challenge: !!payload.challenge });
      ack && ack(res);
      broadcastGameState(room);
    });
  });

  socket.on('draw_card', (payload, ack) => {
    withRoomAndGame((room, game) => {
      const res = game.drawFromPile({ playerId: currentPlayerId });
      ack && ack(res);
      broadcastGameState(room);
    });
  });

  socket.on('pass_after_draw', (payload, ack) => {
    withRoomAndGame((room, game) => {
      const res = game.passTurnAfterDraw({ playerId: currentPlayerId });
      ack && ack(res);
      broadcastGameState(room);
    });
  });

  socket.on('call_uno', (payload, ack) => {
    withRoomAndGame((room, game) => {
      const res = game.callUno({ playerId: currentPlayerId });
      ack && ack(res);
      broadcastGameState(room);
    });
  });

  socket.on('catch_uno', ({ targetId }, ack) => {
    withRoomAndGame((room, game) => {
      const res = game.catchUno({ accuserId: currentPlayerId, targetId });
      ack && ack(res);
      broadcastGameState(room);
    });
  });

  socket.on('next_round', (payload, ack) => {
    withRoomAndGame((room, game) => {
      if (room.hostId !== currentPlayerId) return ack && ack({ error: 'Only host can start next round.' });
      const res = game.startNextRound();
      ack && ack(res);
      broadcastGameState(room);
    });
  });

  function isDebugPlayer() {
    const room = rooms.get(currentRoomCode);
    if (!room) return false;
    const player = room.players.find(p => p.id === currentPlayerId);
    return !!(player && player.debug);
  }

  socket.on('debug_draw_cards', ({ targetId, count }, ack) => {
    if (!isDebugPlayer()) return ack && ack({ error: 'Debug mode not unlocked.' });
    withRoomAndGame((room, game) => {
      const res = game.debugDrawCards(targetId, Math.max(1, Number(count) || 1));
      ack && ack(res);
      broadcastGameState(room);
    });
  });

  socket.on('debug_give_card', ({ targetId, value }, ack) => {
    if (!isDebugPlayer()) return ack && ack({ error: 'Debug mode not unlocked.' });
    if (!['wild', 'wild4'].includes(value)) return ack && ack({ error: 'Unsupported card.' });
    withRoomAndGame((room, game) => {
      const res = game.debugGiveCard(targetId, value);
      ack && ack(res);
      broadcastGameState(room);
    });
  });

  socket.on('debug_toggle_disabled_card', ({ cardId }, ack) => {
    if (!isDebugPlayer()) return ack && ack({ error: 'Debug mode not unlocked.' });
    withRoomAndGame((room, game) => {
      const res = game.debugToggleDisabledCard(cardId);
      ack && ack(res);
      broadcastGameState(room);
    });
  });

  socket.on('debug_login', ({ password }, ack) => {
    const room = rooms.get(currentRoomCode);
    if (!room) return ack && ack({ ok: false, error: 'Not in a room.' });
    if (password !== DEBUG_PASSWORD) return ack && ack({ ok: false, error: 'Wrong password.' });
    const player = room.players.find(p => p.id === currentPlayerId);
    if (player) player.debug = true;
    ack && ack({ ok: true });
    broadcastGameState(room);
  });

  socket.on('leave_room', () => {
    handleDisconnect();
  });

  socket.on('disconnect', () => {
    handleDisconnect();
  });

  function handleDisconnect() {
    const room = rooms.get(currentRoomCode);
    if (!room) return;
    const player = room.players.find(p => p.id === currentPlayerId);
    if (player) player.connected = false;
    if (room.game) {
      const gp = room.game.getPlayer(currentPlayerId);
      if (gp) gp.connected = false;
    }
    broadcastLobby(room);
    broadcastGameState(room);
    // Clean up empty rooms after a delay.
    setTimeout(() => {
      const r = rooms.get(currentRoomCode);
      if (r && r.players.every(p => !p.connected)) {
        rooms.delete(currentRoomCode);
      }
    }, 5 * 60 * 1000);
  }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`UNO server running at http://localhost:${PORT}`);
});
