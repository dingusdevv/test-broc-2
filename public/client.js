(function () {
  const socket = io();

  // ---------- state ----------
  let myPlayerId = null;
  let myRoomCode = null;
  let isHost = false;
  let lastState = null;
  let prevState = null; // previous game_state, used to diff for animations
  let pendingWildCardId = null; // card awaiting color choice
  let pendingWildIsSwap = false;
  let debugUnlocked = false;
  let debugShowHands = false;
  let debugArmedAction = null; // 'draw1' | 'give4' | 'givewild' | null

  // ---------- helpers ----------
  const $ = (sel) => document.querySelector(sel);
  const $all = (sel) => Array.from(document.querySelectorAll(sel));

  function showScreen(id) {
    $all('.screen').forEach(s => s.classList.add('hidden'));
    $(id).classList.remove('hidden');
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => t.classList.add('hidden'), 3200);
  }

  function saveSession(roomCode, playerId) {
    sessionStorage.setItem('uno_room', roomCode);
    sessionStorage.setItem('uno_player', playerId);
  }
  function clearSession() {
    sessionStorage.removeItem('uno_room');
    sessionStorage.removeItem('uno_player');
  }

  const COLOR_HEX = { red: '#e6412f', yellow: '#f2c230', green: '#2fa84f', blue: '#2b6cb0' };
  const SYMBOL = {
    skip: '⦸', reverse: '⇄', draw2: '+2', wild: 'W', wild4: '+4',
    wild_custom: '★', wild_swap: '⇌', wild_shuffle: '⟳',
  };

  function cardLabelShort(card) {
    if (!card) return '';
    if (!isNaN(Number(card.value))) return card.value;
    return SYMBOL[card.value] || card.value;
  }

  function isWild(card) { return !card.color; }

  function renderCardEl(card, opts = {}) {
    const el = document.createElement('div');
    el.className = 'card card-face ' + (card.color || 'wild');
    el.dataset.cardId = card.id;
    const val = document.createElement('div');
    const label = cardLabelShort(card);
    val.className = 'val' + (label.length > 2 ? ' small-symbol' : '');
    val.textContent = label;
    const cTL = document.createElement('div');
    cTL.className = 'corner'; cTL.textContent = label;
    const cBR = document.createElement('div');
    cBR.className = 'corner br'; cBR.textContent = label;
    el.appendChild(cTL); el.appendChild(val); el.appendChild(cBR);
    if (opts.playable === false) el.classList.add('unplayable');
    if (opts.playable === true) el.classList.add('playable');
    return el;
  }

  // ---------- lobby screen wiring ----------
  $all('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      $all('.tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      $all('.tab-panel').forEach(p => p.classList.remove('active'));
      $('#tab-' + tab.dataset.tab).classList.add('active');
    });
  });

  $('#input-extended').addEventListener('change', (e) => {
    $('#extra-wild-choice').classList.toggle('hidden', !e.target.checked);
  });

  function lobbyError(msg) {
    const el = $('#lobby-error');
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  $('#btn-create').addEventListener('click', () => {
    const name = $('#input-name').value.trim() || 'Player';
    const extendedDeck = $('#input-extended').checked;
    const extraWild = (document.querySelector('input[name=extraWild]:checked') || {}).value || 'swap';
    const targetScore = Number($('#input-target').value) || 500;
    socket.emit('create_room', { name, options: { extendedDeck, extraWild, targetScore } }, (res) => {
      if (!res.ok) return lobbyError(res.error || 'Could not create room.');
      myPlayerId = res.playerId; myRoomCode = res.roomCode;
      saveSession(myRoomCode, myPlayerId);
      enterWaitingRoom();
    });
  });

  $('#btn-join').addEventListener('click', () => {
    const name = $('#input-name').value.trim() || 'Player';
    const roomCode = $('#input-code').value.trim().toUpperCase();
    if (!roomCode) return lobbyError('Enter a room code.');
    socket.emit('join_room', { name, roomCode }, (res) => {
      if (!res.ok) return lobbyError(res.error || 'Could not join room.');
      myPlayerId = res.playerId; myRoomCode = res.roomCode;
      saveSession(myRoomCode, myPlayerId);
      enterWaitingRoom();
    });
  });

  function enterWaitingRoom() {
    $('#lobby-error').classList.add('hidden');
    $('#waiting-code').textContent = myRoomCode;
    showScreen('#screen-waiting');
  }

  $('#btn-leave-waiting').addEventListener('click', () => {
    socket.emit('leave_room');
    clearSession();
    location.reload();
  });

  $('#btn-back-lobby').addEventListener('click', () => {
    clearSession();
    location.reload();
  });

  $('#btn-start').addEventListener('click', () => {
    const extendedDeck = $('#wait-input-extended').checked;
    const targetScore = Number($('#wait-input-target').value) || 500;
    socket.emit('start_game', { options: { extendedDeck, targetScore } }, (res) => {
      if (!res.ok) toast(res.error || 'Could not start game.');
    });
  });

  socket.on('room_update', (lobby) => {
    isHost = lobby.hostId === myPlayerId;
    if (lobby.started) return; // game_state will drive the game screen
    $('#waiting-code').textContent = lobby.roomCode;
    const list = $('#waiting-players');
    list.innerHTML = '';
    lobby.players.forEach(p => {
      const li = document.createElement('li');
      li.className = p.connected ? '' : 'offline';
      li.innerHTML = `<span><span class="dot"></span>${escapeHtml(p.name)}${p.id === lobby.hostId ? ' (host)' : ''}</span>`;
      list.appendChild(li);
    });
    $('#host-controls').classList.toggle('hidden', !isHost);
    $('#waiting-hint').textContent = isHost
      ? ''
      : 'Waiting for the host to start the game…';
    if (document.querySelector('#screen-waiting').classList.contains('hidden') &&
        document.querySelector('#screen-game').classList.contains('hidden') === false) {
      // already in game, ignore
    } else {
      showScreen('#screen-waiting');
    }
  });

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ---------- reconnect on load ----------
  window.addEventListener('load', () => {
    const roomCode = sessionStorage.getItem('uno_room');
    const playerId = sessionStorage.getItem('uno_player');
    if (roomCode && playerId) {
      socket.emit('rejoin_room', { roomCode, playerId }, (res) => {
        if (res && res.ok) {
          myPlayerId = playerId; myRoomCode = roomCode;
          if (res.started) showScreen('#screen-game'); else enterWaitingRoom();
        } else {
          clearSession();
        }
      });
    }
  });

  // ---------- game state rendering ----------
  socket.on('game_state', (state) => {
    const previous = lastState;
    prevState = previous;

    const playEvent = detectPlayEvent(previous, state);
    const drawEvent = detectDrawEvent(previous, state);

    // Capture animation start positions from the CURRENT (pre-update) DOM,
    // before we overwrite it with the new state. This is what makes the
    // animation actually work for your own plays too, not just opponents'.
    let flightPlan = null;
    if (playEvent) flightPlan = buildPlayFlight(playEvent);
    else if (drawEvent) flightPlan = buildDrawFlight(drawEvent);

    lastState = state;
    showScreen('#screen-game');
    renderGame(state);

    if (flightPlan) runFlight(flightPlan);
    const banner = playEvent ? bannerTextForPlay(previous, state, playEvent) : null;
    if (banner) showEventBanner(banner);
  });

  // Compare two consecutive states to figure out if a card was just played
  // (discard pile grew by one) so we can animate it flying from the player's
  // area to the discard pile.
  function detectPlayEvent(prev, next) {
    if (!prev || !next) return null;
    if (next.discardCount <= prev.discardCount) return null;
    if (!next.topCard) return null;
    let playerId = null;
    for (const p of prev.players) {
      const np = next.players.find(x => x.id === p.id);
      if (np && np.handCount === p.handCount - 1) { playerId = p.id; break; }
    }
    if (!playerId) playerId = prev.currentPlayerId;
    if (!playerId) return null;
    return { playerId, card: next.topCard };
  }

  // Detect "I just drew a card from the pile" (my hand grew by one and I'm
  // the one who was current / requested it) so we can fly a card-back from
  // the draw pile into my hand.
  function detectDrawEvent(prev, next) {
    if (!prev || !next) return null;
    const meNext = next.players.find(p => p.id === myPlayerId);
    const mePrev = prev.players.find(p => p.id === myPlayerId);
    if (!meNext || !mePrev) return null;
    if (meNext.handCount === mePrev.handCount + 1 && next.drawPileCount < prev.drawPileCount) {
      return { playerId: myPlayerId };
    }
    return null;
  }

  function bannerTextForPlay(prev, next, playEvent) {
    const player = next.players.find(p => p.id === playEvent.playerId);
    const name = player ? (player.id === myPlayerId ? 'You' : player.name) : 'Someone';
    const card = playEvent.card;
    const map = {
      skip: `${name} played Skip — next player loses their turn`,
      reverse: `${name} played Reverse — direction flipped`,
      draw2: `${name} played Draw Two — next player draws 2 & is skipped`,
      wild: `${name} played Wild — color is now ${next.currentColor}`,
      wild4: `${name} played Wild Draw Four`,
      wild_swap: `${name} played Wild Swap Hands`,
      wild_shuffle: `${name} played Wild Shuffle Hands — all hands reshuffled!`,
      wild_custom: `${name} played a Customizable Wild`,
    };
    return map[card.value] || null;
  }

  let bannerTimer = null;
  function showEventBanner(text) {
    const el = $('#event-banner');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => el.classList.remove('show'), 1900);
  }

  // Build a flight plan (source rect, target rect, ghost element) for a
  // played card, reading positions from the DOM as it looks RIGHT NOW
  // (i.e. before the state update is painted).
  function buildPlayFlight(playEvent) {
    const discardEl = $('#discard-pile-wrap');
    if (!discardEl) return null;
    const targetRect = discardEl.getBoundingClientRect();
    let sourceRect = null;

    if (playEvent.playerId === myPlayerId) {
      const handEl = document.querySelector(`#my-hand .card[data-card-id="${playEvent.card.id}"]`);
      if (handEl) {
        sourceRect = handEl.getBoundingClientRect();
        handEl.classList.add('playing-out');
      }
    } else {
      const oppFan = document.querySelector(`.opp[data-player-id="${playEvent.playerId}"] .opp-fan`);
      if (oppFan) sourceRect = oppFan.getBoundingClientRect();
    }
    if (!sourceRect) {
      // Fallback: fly from screen center-bottom so something still shows.
      sourceRect = { left: window.innerWidth / 2 - 42, top: window.innerHeight - 160, width: 84, height: 118 };
    }
    const ghost = renderCardEl(playEvent.card);
    return { sourceRect, targetRect, ghost, rotate: true };
  }

  // Build a flight plan for drawing a card: card-back flies from the draw
  // pile to roughly where your hand sits.
  function buildDrawFlight() {
    const drawEl = $('#draw-pile');
    const handWrap = $('#my-hand-wrap');
    if (!drawEl || !handWrap) return null;
    const sourceRect = drawEl.getBoundingClientRect();
    const targetRect = handWrap.getBoundingClientRect();
    const ghost = document.createElement('div');
    ghost.className = 'card card-back';
    return { sourceRect, targetRect, ghost, rotate: false };
  }

  function runFlight(plan) {
    if (!plan) return;
    const { sourceRect, targetRect, ghost } = plan;
    const layer = $('#fly-layer');
    ghost.classList.add('flying-card');
    ghost.style.transform = `translate(${sourceRect.left}px, ${sourceRect.top}px)`;
    layer.appendChild(ghost);

    const dx = targetRect.left + targetRect.width / 2 - sourceRect.width / 2;
    const dy = targetRect.top + targetRect.height / 2 - sourceRect.height / 2;
    const rot = plan.rotate ? (Math.random() * 16 - 8).toFixed(1) : 0;

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        ghost.style.transform = `translate(${dx}px, ${dy}px) rotate(${rot}deg)`;
        ghost.style.opacity = '0.15';
      });
    });

    setTimeout(() => ghost.remove(), 520);
  }

  function myPlayer(state) {
    return state.players.find(p => p.id === myPlayerId);
  }

  function renderGame(state) {
    $('#game-room-code').textContent = state.roomCode;
    $('#direction-indicator').textContent = state.direction === 1 ? '↻ clockwise' : '↺ counter-clockwise';
    $('#target-score-display').textContent = state.targetScore;

    // Opponents strip — each shown as a small fanned stack of face-down
    // mini-cards (so you can see roughly how many cards they hold at a
    // glance) plus an exact-count badge. If debug mode has revealed hands
    // (password-gated), show real card faces instead and list them in the
    // debug panel too.
    const seatLeft = $('#opponents-left');
    const seatTop = $('#opponents-top');
    const seatRight = $('#opponents-right');
    seatLeft.innerHTML = '';
    seatTop.innerHTML = '';
    seatRight.innerHTML = '';
    const revealHands = debugUnlocked && debugShowHands;
    const debugLines = [];
    const others = state.players.filter(p => p.id !== myPlayerId);
    // Seat opponents around the table like a real Uno table: first joined
    // sits to your left, last joined to your right, everyone else fans
    // across the top. With just one opponent they sit straight across
    // from you at the top.
    const seatFor = (index, total) => {
      if (total <= 1) return seatTop;
      if (index === 0) return seatLeft;
      if (index === total - 1) return seatRight;
      return seatTop;
    };
    others.forEach((p, index) => {
      const div = document.createElement('div');
      div.className = 'opp' + (p.id === state.currentPlayerId ? ' active-turn' : '') + (p.connected ? '' : ' offline');
      div.dataset.playerId = p.id;
      let flag = '';
      if (p.handCount === 1 && !state.unoCalled[p.id]) flag = 'no UNO called!';

      const fan = document.createElement('div');
      fan.className = 'opp-fan';
      if (revealHands && p.hand) {
        fan.classList.add('revealed');
        const top = state.topCard;
        p.hand.forEach(card => {
          const mini = renderCardEl(card);
          mini.classList.add('mini-real-card');
          const isDisabled = (state.disabledCardIds || []).includes(card.id);
          if (isDisabled) {
            mini.classList.add('debug-disabled');
          } else if (top && !canPlayClientSide(card, top, state.currentColor)) {
            mini.classList.add('unplayable');
          }
          mini.title = isDisabled ? 'Marked unusable — click to allow again' : 'Click to mark unusable for this player';
          mini.addEventListener('click', (e) => {
            e.stopPropagation();
            socket.emit('debug_toggle_disabled_card', { cardId: card.id }, () => {});
          });
          fan.appendChild(mini);
        });
        debugLines.push(`<div class="opp-hand-line"><b>${escapeHtml(p.name)}</b>: ${p.hand.map(c => (c.color ? c.color + ' ' : '') + cardLabelShort(c)).join(', ')}</div>`);
      } else {
        const maxShown = Math.min(p.handCount, 7);
        for (let i = 0; i < maxShown; i++) {
          const mc = document.createElement('div');
          mc.className = 'mini-card';
          fan.appendChild(mc);
        }
      }
      const badge = document.createElement('div');
      badge.className = 'opp-count-badge';
      badge.textContent = p.handCount;

      div.innerHTML = `<div class="opp-name">${escapeHtml(p.name)}</div>`;
      div.appendChild(fan);
      div.appendChild(badge);
      const rest = document.createElement('div');
      rest.innerHTML = `<div class="opp-score">${p.score} pts</div><div class="opp-flags">${flag}</div>`;
      div.appendChild(rest);
      div.addEventListener('click', () => {
        if (!debugArmedAction) return;
        performDebugAction(debugArmedAction, p.id);
        setArmedAction(null);
      });
      seatFor(index, others.length).appendChild(div);
    });
    if (debugUnlocked) {
      $('#debug-info').innerHTML = debugLines.join('') || '<div class="opp-hand-line">Enable "Reveal opponents\' hands" to list cards here.</div>';
    }

    // Discard / draw piles
    $('#draw-count').textContent = state.drawPileCount;
    const discardTop = $('#discard-top');
    discardTop.innerHTML = '';
    if (state.topCard) discardTop.appendChild(renderCardEl(state.topCard));

    const colorInd = $('#color-indicator');
    colorInd.className = 'color-indicator' + (state.currentColor ? ' ' + state.currentColor : '');
    colorInd.style.display = state.currentColor ? 'block' : 'none';

    // Turn banner
    const me = myPlayer(state);
    const turnBanner = $('#turn-banner');
    if (state.roundOver) {
      turnBanner.textContent = '';
    } else if (state.currentPlayerId === myPlayerId) {
      turnBanner.textContent = "Your turn";
    } else {
      const cp = state.players.find(p => p.id === state.currentPlayerId);
      turnBanner.textContent = cp ? `${cp.name}'s turn…` : '';
    }

    // My name / score
    $('#my-name-label').textContent = me ? `${me.name} (you)` : '';
    $('#my-score-label').textContent = me ? `${me.score} pts` : '';

    // My hand
    const handWrap = $('#my-hand');
    handWrap.innerHTML = '';
    const myTurn = state.currentPlayerId === myPlayerId && !state.roundOver && !state.gameOver;
    const myDrawDecision = myTurn && state.phase === 'awaiting_draw_decision' &&
      state.pendingDrawnCard && state.pendingDrawnCard.playerId === myPlayerId;
    const canActNow = myTurn && (state.phase === 'awaiting_play' || myDrawDecision);
    const top = state.topCard;
    if (me && me.hand) {
      me.hand.forEach(card => {
        let clickable = false;
        if (canActNow) {
          if (myDrawDecision) {
            clickable = card.id === state.pendingDrawnCard.cardId && canPlayClientSide(card, top, state.currentColor);
          } else {
            clickable = canPlayClientSide(card, top, state.currentColor);
          }
        }
        const el = renderCardEl(card, { playable: clickable });
        if (!clickable) el.classList.add('unplayable');
        el.addEventListener('click', () => {
          if (debugArmedAction) {
            performDebugAction(debugArmedAction, myPlayerId);
            setArmedAction(null);
            return;
          }
          if (clickable) attemptPlay(card);
        });
        handWrap.appendChild(el);
      });
    }

    // Action row: draw / pass / uno
    const actionRow = $('#action-row');
    const btnDraw = $('#btn-draw');
    const btnPass = $('#btn-pass-drawn');
    const btnUno = $('#btn-call-uno');
    let showActions = false;

    if (myTurn && state.phase === 'awaiting_play') {
      showActions = true;
      btnDraw.classList.remove('hidden');
      btnPass.classList.add('hidden');
    } else if (myTurn && state.phase === 'awaiting_draw_decision' && state.pendingDrawnCard && state.pendingDrawnCard.playerId === myPlayerId) {
      showActions = true;
      btnDraw.classList.add('hidden');
      btnPass.classList.remove('hidden');
    } else {
      btnDraw.classList.add('hidden');
      btnPass.classList.add('hidden');
    }

    if (me && me.hand && me.hand.length === 1 && !state.unoCalled[myPlayerId]) {
      btnUno.classList.remove('hidden');
      showActions = true;
    } else {
      btnUno.classList.add('hidden');
    }

    actionRow.classList.toggle('hidden', !showActions);

    // Catch-UNO row: show buttons for any opponent sitting at 1 card w/o calling.
    const catchRow = $('#catch-row');
    catchRow.innerHTML = '';
    state.players.forEach(p => {
      if (p.id === myPlayerId) return;
      if (p.handCount === 1 && !state.unoCalled[p.id]) {
        const b = document.createElement('button');
        b.textContent = `Catch ${p.name} (no UNO)!`;
        b.addEventListener('click', () => socket.emit('catch_uno', { targetId: p.id }));
        catchRow.appendChild(b);
      }
    });

    // Draw pile click
    $('#draw-pile').onclick = () => {
      if (myTurn && state.phase === 'awaiting_play') {
        socket.emit('draw_card', {}, (res) => {
          if (res && res.error) toast(res.error);
        });
      }
    };
    btnDraw.onclick = () => $('#draw-pile').onclick();
    btnPass.onclick = () => socket.emit('pass_after_draw', {}, (res) => { if (res && res.error) toast(res.error); });
    btnUno.onclick = () => socket.emit('call_uno', {}, (res) => { if (res && res.error) toast(res.error); });

    // Wild Draw Four response modal
    if (state.phase === 'awaiting_wd4_response' && state.pendingWD4 && state.pendingWD4.targetId === myPlayerId) {
      const played = state.players.find(p => p.id === state.pendingWD4.playerId);
      $('#wd4-sub').textContent = `${played ? played.name : 'A player'} played Wild Draw Four. Challenge if you think they had a matching color card, or accept and draw 4.`;
      showModal('#modal-wd4');
    } else {
      hideModal('#modal-wd4');
    }

    // Round over modal
    if (state.roundOver && !state.gameOver) {
      const scores = [...state.players].sort((a, b) => b.score - a.score);
      const topScore = scores[0].score;
      $('#round-scores').innerHTML = scores.map(p =>
        `<div class="row${p.score === topScore ? ' winner' : ''}"><span>${escapeHtml(p.name)}</span><span>${p.score} pts</span></div>`
      ).join('');
      $('#round-title').textContent = 'Round over!';
      $('#btn-next-round').classList.toggle('hidden', !isHost);
      $('#round-wait-hint').classList.toggle('hidden', isHost);
      showModal('#modal-round');
    } else {
      hideModal('#modal-round');
    }

    // Game over modal
    if (state.gameOver) {
      hideModal('#modal-round');
      const scores = [...state.players].sort((a, b) => b.score - a.score);
      const winner = state.players.find(p => p.id === state.winnerOfMatch);
      $('#gameover-title').textContent = winner ? `${winner.name} wins the match! 🎉` : 'Match over!';
      $('#gameover-scores').innerHTML = scores.map(p =>
        `<div class="row${p.id === state.winnerOfMatch ? ' winner' : ''}"><span>${escapeHtml(p.name)}</span><span>${p.score} pts</span></div>`
      ).join('');
      showModal('#modal-gameover');
    } else {
      hideModal('#modal-gameover');
    }
  }

  function canPlayClientSide(card, top, currentColor) {
    if (!top) return true;
    if (isWild(card)) return true;
    if (card.color === currentColor) return true;
    if (card.value === top.value) return true;
    return false;
  }

  function showModal(sel) { $(sel).classList.remove('hidden'); }
  function hideModal(sel) { $(sel).classList.add('hidden'); }

  // ---------- playing a card ----------
  function attemptPlay(card) {
    if (isWild(card)) {
      pendingWildCardId = card.id;
      pendingWildIsSwap = card.value === 'wild_swap';
      showModal('#modal-color');
      return;
    }
    doPlay(card.id, null, null);
  }

  function doPlay(cardId, chosenColor, swapTargetId) {
    socket.emit('play_card', { cardId, chosenColor, swapTargetId }, (res) => {
      if (res && res.error) toast(res.error);
    });
  }

  $all('.color-pick').forEach(btn => {
    btn.addEventListener('click', () => {
      const color = btn.dataset.color;
      hideModal('#modal-color');
      const cardId = pendingWildCardId;
      pendingWildCardId = null;
      if (pendingWildIsSwap) {
        pendingWildIsSwap = false;
        openSwapModal(cardId, color);
      } else {
        doPlay(cardId, color, null);
      }
    });
  });

  function openSwapModal(cardId, chosenColor) {
    const list = $('#swap-target-list');
    list.innerHTML = '';
    (lastState ? lastState.players : []).filter(p => p.id !== myPlayerId).forEach(p => {
      const b = document.createElement('button');
      b.textContent = `${p.name} (${p.handCount} cards)`;
      b.addEventListener('click', () => {
        hideModal('#modal-swap');
        doPlay(cardId, chosenColor, p.id);
      });
      list.appendChild(b);
    });
    showModal('#modal-swap');
  }

  // ---------- WD4 response ----------
  $('#btn-wd4-challenge').addEventListener('click', () => {
    socket.emit('respond_wd4', { challenge: true }, (res) => { if (res && res.error) toast(res.error); });
    hideModal('#modal-wd4');
  });
  $('#btn-wd4-accept').addEventListener('click', () => {
    socket.emit('respond_wd4', { challenge: false }, (res) => { if (res && res.error) toast(res.error); });
    hideModal('#modal-wd4');
  });

  // ---------- next round ----------
  $('#btn-next-round').addEventListener('click', () => {
    socket.emit('next_round', {}, (res) => { if (res && res.error) toast(res.error); });
  });

  // ---------- debug corner ----------
  $('#debug-toggle-btn').addEventListener('click', () => {
    $('#debug-panel').classList.toggle('hidden');
  });
  document.addEventListener('click', (e) => {
    const corner = $('#debug-corner');
    if (!corner.contains(e.target)) $('#debug-panel').classList.add('hidden');
  });
  $('#debug-submit').addEventListener('click', submitDebugPassword);
  $('#debug-password').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitDebugPassword(); });

  function submitDebugPassword() {
    const password = $('#debug-password').value;
    socket.emit('debug_login', { password }, (res) => {
      const errEl = $('#debug-error');
      if (res && res.ok) {
        debugUnlocked = true;
        errEl.classList.add('hidden');
        $('#debug-login-block').classList.add('hidden');
        $('#debug-tools-block').classList.remove('hidden');
        $('#debug-corner').classList.add('debug-active');
        if (lastState) renderGame(lastState);
      } else {
        errEl.textContent = (res && res.error) || 'Could not verify password.';
        errEl.classList.remove('hidden');
      }
    });
  }

  $('#debug-show-hands').addEventListener('change', (e) => {
    debugShowHands = e.target.checked;
    if (lastState) renderGame(lastState);
  });

  // ---------- debug: draw-for / give-card actions ----------
  const DEBUG_ACTION_LABELS = {
    draw1: 'Click an opponent (or your own hand) to draw 1 card…',
    give4: 'Click an opponent (or your own hand) to give a Wild Draw Four…',
    givewild: 'Click an opponent (or your own hand) to give a Wild…',
  };
  const DEBUG_ARM_BTN_IDS = { draw1: '#debug-arm-draw1', give4: '#debug-arm-give4', givewild: '#debug-arm-givewild' };

  function setArmedAction(action) {
    debugArmedAction = action;
    document.body.classList.toggle('debug-targeting', !!action);
    Object.values(DEBUG_ARM_BTN_IDS).forEach(sel => $(sel).classList.remove('armed'));
    const hint = $('#debug-armed-hint');
    if (action) {
      $(DEBUG_ARM_BTN_IDS[action]).classList.add('armed');
      hint.textContent = DEBUG_ACTION_LABELS[action];
      hint.classList.remove('hidden');
    } else {
      hint.classList.add('hidden');
    }
  }

  function performDebugAction(action, targetId) {
    if (action === 'draw1') {
      socket.emit('debug_draw_cards', { targetId, count: 1 }, (res) => { if (res && res.error) toast(res.error); });
    } else if (action === 'give4') {
      socket.emit('debug_give_card', { targetId, value: 'wild4' }, (res) => { if (res && res.error) toast(res.error); });
    } else if (action === 'givewild') {
      socket.emit('debug_give_card', { targetId, value: 'wild' }, (res) => { if (res && res.error) toast(res.error); });
    }
  }

  $('#debug-arm-draw1').addEventListener('click', () => setArmedAction(debugArmedAction === 'draw1' ? null : 'draw1'));
  $('#debug-arm-give4').addEventListener('click', () => setArmedAction(debugArmedAction === 'give4' ? null : 'give4'));
  $('#debug-arm-givewild').addEventListener('click', () => setArmedAction(debugArmedAction === 'givewild' ? null : 'givewild'));

  // Let an armed debug action also target yourself by clicking anywhere in
  // your hand area (name row, padding, etc). Individual cards handle the
  // armed-action click themselves; this covers clicks that land elsewhere
  // inside the wrapper.
  $('#my-hand-wrap').addEventListener('click', () => {
    if (!debugArmedAction) return;
    performDebugAction(debugArmedAction, myPlayerId);
    setArmedAction(null);
  });

  socket.on('connect_error', () => toast('Connection error — retrying…'));
})();
