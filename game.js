// game.js - Official-rules UNO engine (no external deps, pure logic)

const COLORS = ['red', 'yellow', 'green', 'blue'];

function makeId(prefix) {
  return prefix + '_' + Math.random().toString(36).slice(2, 10);
}

// Build a standard 108-card deck. If extended=true, add the 4 modern
// wild cards Mattel introduced (112-card deck): 3 "Customizable" wilds
// (treated as ordinary Wild cards for color-choice purposes, since their
// house-rule text is defined by the table before play) plus either a
// Wild Swap Hands or Wild Shuffle Hands card (host's choice).
function createDeck(options = {}) {
  const { extended = false, extraWild = 'swap' } = options;
  const deck = [];
  let uid = 0;
  const push = (color, value) => deck.push({ id: 'c' + (uid++), color, value });

  for (const color of COLORS) {
    push(color, '0');
    for (let n = 1; n <= 9; n++) { push(color, String(n)); push(color, String(n)); }
    for (let i = 0; i < 2; i++) {
      push(color, 'skip');
      push(color, 'reverse');
      push(color, 'draw2');
    }
  }
  for (let i = 0; i < 4; i++) push(null, 'wild');
  for (let i = 0; i < 4; i++) push(null, 'wild4');

  if (extended) {
    for (let i = 0; i < 3; i++) push(null, 'wild_custom');
    push(null, extraWild === 'shuffle' ? 'wild_shuffle' : 'wild_swap');
  }
  return deck;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function isWildValue(v) {
  return v === 'wild' || v === 'wild4' || v === 'wild_custom' || v === 'wild_swap' || v === 'wild_shuffle';
}

function cardLabel(card) {
  if (!card) return '';
  const map = {
    skip: 'Skip', reverse: 'Reverse', draw2: 'Draw Two',
    wild: 'Wild', wild4: 'Wild Draw Four', wild_custom: 'Wild (Customizable)',
    wild_swap: 'Wild Swap Hands', wild_shuffle: 'Wild Shuffle Hands',
  };
  return map[card.value] || card.value;
}

function cardScoreValue(card) {
  if (!isNaN(Number(card.value))) return Number(card.value);
  if (['skip', 'reverse', 'draw2'].includes(card.value)) return 20;
  if (['wild', 'wild4'].includes(card.value)) return 50;
  if (['wild_custom', 'wild_swap', 'wild_shuffle'].includes(card.value)) return 40;
  return 0;
}

class Game {
  constructor(roomCode, players, options = {}) {
    this.roomCode = roomCode;
    this.options = { extendedDeck: false, extraWild: 'swap', targetScore: 500, ...options };
    // players: [{id, name}]
    this.players = players.map(p => ({ id: p.id, name: p.name, hand: [], score: 0, connected: true }));
    this.direction = 1; // 1 clockwise, -1 counterclockwise
    this.currentIndex = 0;
    this.discard = [];
    this.drawPile = [];
    this.currentColor = null;
    this.phase = 'awaiting_play'; // awaiting_play | awaiting_draw_decision | awaiting_wd4_response
    this.log = [];
    this.pendingWD4 = null; // {playerId, snapshotHand, targetId}
    this.pendingDrawnCard = null; // {playerId, card}
    this.unoCalled = {}; // playerId -> bool (true if declared while at 1 card)
    this.roundOver = false;
    this.gameOver = false;
    this.winnerOfMatch = null;
    this.disabledCardIds = new Set(); // debug-only: card ids forced unplayable
    this.startNewRound(true);
  }

  addLog(msg) {
    this.log.push({ t: Date.now(), msg });
    if (this.log.length > 200) this.log.shift();
  }

  activePlayers() {
    return this.players;
  }

  startNewRound(isFirstRound) {
    this.roundOver = false;
    this.discard = [];
    this.unoCalled = {};
    this.pendingWD4 = null;
    this.pendingDrawnCard = null;
    this.direction = 1;
    this.disabledCardIds = new Set();
    const deck = shuffle(createDeck({ extended: this.options.extendedDeck, extraWild: this.options.extraWild }));
    for (const p of this.players) p.hand = [];
    let di = 0;
    for (let r = 0; r < 7; r++) {
      for (const p of this.players) {
        p.hand.push(deck[di++]);
      }
    }
    this.drawPile = deck.slice(di);

    // Flip first card, handling special "turned up at start" rules.
    let first = this.drawPile.pop();
    while (first && first.value === 'wild4') {
      // Return WD4 to deck, reshuffle, draw again.
      this.drawPile.push(first);
      shuffle(this.drawPile);
      first = this.drawPile.pop();
    }
    this.discard.push(first);
    this.currentColor = first.color;
    this.currentIndex = 0;
    this.phase = 'awaiting_play';

    this.addLog(`New round dealt. Top card: ${cardLabel(first)}${first.color ? ' (' + first.color + ')' : ''}`);

    // Apply start-of-round effect of the first card.
    if (first.value === 'reverse') {
      if (this.players.length === 2) {
        this.currentIndex = 0; // acts like skip in 2p -> dealer(index0) goes first still, next player loses turn effectively
        this.addLog(`${this.players[0].name} starts (Reverse acts as Skip in 2-player).`);
      } else {
        this.direction = -1;
        this.currentIndex = 0;
        this.addLog(`Dealer goes first, direction reversed (${this.players[0].name}'s turn).`);
      }
    } else if (first.value === 'skip') {
      this.currentIndex = this.nextIndex(0);
      this.addLog(`${this.players[0].name}'s turn was skipped by the starting card.`);
    } else if (first.value === 'draw2') {
      const p0 = this.players[0];
      this.drawCards(p0, 2);
      this.addLog(`${p0.name} drew 2 from the starting card and is skipped.`);
      this.currentIndex = this.nextIndex(0);
    } else if (first.value === 'wild') {
      this.phase = 'awaiting_color';
      this.addLog(`${this.players[0].name} must choose the starting color.`);
    } else if (first.value === 'wild_custom' || first.value === 'wild_swap' || first.value === 'wild_shuffle') {
      this.phase = 'awaiting_color';
      this.addLog(`${this.players[0].name} must choose the starting color.`);
    }
  }

  nextIndex(from) {
    const n = this.players.length;
    return (from + this.direction + n) % n;
  }

  currentPlayer() {
    return this.players[this.currentIndex];
  }

  getPlayer(id) {
    return this.players.find(p => p.id === id);
  }

  ensureDrawPile(minCount = 1) {
    while (this.drawPile.length < minCount) {
      if (this.discard.length <= 1) break; // nothing to recycle
      const top = this.discard.pop();
      const rest = this.discard;
      this.discard = [top];
      // Reset wild cards' locked color memory doesn't matter, they keep color=null intrinsically already
      this.drawPile.push(...shuffle(rest));
      this.addLog('Draw pile empty: reshuffled discard pile into a new draw pile.');
    }
  }

  drawCards(player, n) {
    const drawn = [];
    for (let i = 0; i < n; i++) {
      this.ensureDrawPile(1);
      if (this.drawPile.length === 0) break; // truly out of cards
      const c = this.drawPile.pop();
      player.hand.push(c);
      drawn.push(c);
    }
    return drawn;
  }

  canPlay(card, topCard, currentColor) {
    if (isWildValue(card.value)) return true;
    if (card.color === currentColor) return true;
    if (card.value === topCard.value) return true;
    return false;
  }

  // Main action: a player attempts to play a card from hand.
  playCard({ playerId, cardId, chosenColor, swapTargetId }) {
    if (this.roundOver || this.gameOver) return { error: 'Round is over.' };
    if (this.phase === 'awaiting_wd4_response') return { error: 'Waiting on Wild Draw Four response.' };
    if (this.phase === 'awaiting_color') return { error: 'Waiting on color choice.' };
    const player = this.getPlayer(playerId);
    if (!player) return { error: 'Unknown player.' };
    if (this.currentPlayer().id !== playerId) return { error: "It's not your turn." };

    const idx = player.hand.findIndex(c => c.id === cardId);
    if (idx === -1) return { error: "You don't have that card." };
    const card = player.hand[idx];
    const top = this.discard[this.discard.length - 1];

    if (this.disabledCardIds.has(card.id)) {
      return { error: 'That card has been marked unusable.' };
    }

    if (!this.canPlay(card, top, this.currentColor)) {
      return { error: "That card doesn't match the color, number, or symbol in play." };
    }

    if (isWildValue(card.value) && !card.color && !chosenColor) {
      return { error: 'Choose a color for this Wild card.', needsColor: true };
    }

    // A play always resolves whatever "drew a card this turn" state was
    // pending — otherwise the flag survives into future turns and every
    // later draw_card attempt gets wrongly rejected with "already drew".
    this.pendingDrawnCard = null;

    // Remove from hand, place on discard.
    player.hand.splice(idx, 1);
    this.discard.push(card);

    // UNO calling bookkeeping: reset flag; must be re-declared any time hand becomes 1.
    if (player.hand.length !== 1) delete this.unoCalled[player.id];
    if (player.hand.length === 1) this.unoCalled[player.id] = false;

    this.addLog(`${player.name} played ${cardLabel(card)}${card.color ? ' (' + card.color + ')' : ''}.`);

    // Check round win.
    if (player.hand.length === 0) {
      this.finishRound(player);
      return { ok: true, roundOver: true };
    }

    // Handle card effects.
    if (isWildValue(card.value)) {
      this.currentColor = chosenColor;
      this.addLog(`${player.name} chose ${chosenColor} as the new color.`);
    } else {
      this.currentColor = card.color;
    }

    if (card.value === 'wild4') {
      // Snapshot player's hand BEFORE this card was removed is needed for
      // legality check: did they hold any card matching the color that was
      // in play at the time (i.e., before this play)? We captured `top`'s
      // color/effective currentColor prior to this move as colorAtPlay.
      const colorAtPlay = top.color || this.currentColor; // color in effect before this play
      const handAtPlayTime = [...player.hand, card]; // hand right before removal
      const hadMatch = handAtPlayTime.some(c => c.id !== card.id && c.color === colorAtPlay);
      const targetIdx = this.nextIndex(this.currentIndex);
      this.pendingWD4 = {
        playerId: player.id,
        targetId: this.players[targetIdx].id,
        hadMatchingColor: hadMatch,
      };
      this.phase = 'awaiting_wd4_response';
      this.currentIndex = targetIdx;
      this.addLog(`${this.players[targetIdx].name} may challenge the Wild Draw Four or draw 4 and pass.`);
      return { ok: true, wd4Pending: true };
    }

    if (card.value === 'wild_swap') {
      if (!swapTargetId || swapTargetId === player.id) {
        // Should have been provided; if missing just skip swap gracefully.
        this.addLog(`${player.name} played Wild Swap Hands but chose no target; no swap occurred.`);
      } else {
        const target = this.getPlayer(swapTargetId);
        if (target) {
          const tmp = player.hand;
          player.hand = target.hand;
          target.hand = tmp;
          this.addLog(`${player.name} swapped hands with ${target.name}.`);
        }
      }
      this.advanceTurn(1);
      return { ok: true };
    }

    if (card.value === 'wild_shuffle') {
      const allCards = [];
      for (const p of this.players) { allCards.push(...p.hand); p.hand = []; }
      shuffle(allCards);
      let di = 0;
      let dealIdx = this.nextIndex(this.currentIndex);
      // Deal one-by-one clockwise-by-direction starting left of player, until exhausted.
      const order = [];
      for (let i = 0; i < this.players.length; i++) {
        order.push(this.players[(dealIdx + i * this.direction + this.players.length * 4) % this.players.length]);
      }
      let oi = 0;
      while (allCards.length) {
        order[oi % order.length].hand.push(allCards.pop());
        oi++;
      }
      this.addLog(`${player.name} played Wild Shuffle Hands! All hands were collected, shuffled, and redealt.`);
      this.advanceTurn(1);
      return { ok: true };
    }

    if (card.value === 'wild_custom') {
      this.addLog(`(House rule card played — apply your table's agreed rule for it.)`);
      this.advanceTurn(1);
      return { ok: true };
    }

    if (card.value === 'skip') {
      const skippedIdx = this.nextIndex(this.currentIndex);
      this.addLog(`${this.players[skippedIdx].name}'s turn is skipped.`);
      this.currentIndex = this.nextIndex(skippedIdx);
      this.phase = 'awaiting_play';
      return { ok: true };
    }

    if (card.value === 'reverse') {
      if (this.players.length === 2) {
        // Acts as Skip.
        const skippedIdx = this.nextIndex(this.currentIndex);
        this.addLog(`Reverse acts as Skip: ${this.players[skippedIdx].name}'s turn is skipped.`);
        this.currentIndex = this.nextIndex(skippedIdx);
      } else {
        this.direction *= -1;
        this.addLog(`Direction reversed.`);
        this.currentIndex = this.nextIndex(this.currentIndex);
      }
      this.phase = 'awaiting_play';
      return { ok: true };
    }

    if (card.value === 'draw2') {
      const targetIdx = this.nextIndex(this.currentIndex);
      const target = this.players[targetIdx];
      const drawn = this.drawCards(target, 2);
      this.addLog(`${target.name} draws ${drawn.length} card(s) and is skipped.`);
      if (this.players.length === 2) {
        // Two-player: after forced draw, play resumes back on the player who played it.
        this.currentIndex = this.currentIndex; // stays same player's turn effectively
        this.phase = 'awaiting_play';
        this.addLog(`${player.name} plays again (2-player Draw Two rule).`);
        return { ok: true };
      }
      this.currentIndex = this.nextIndex(targetIdx);
      this.phase = 'awaiting_play';
      return { ok: true };
    }

    // Plain number card.
    this.advanceTurn(1);
    return { ok: true };
  }

  // Advance the turn pointer by `steps` player-slots in current direction.
  advanceTurn(steps) {
    let idx = this.currentIndex;
    for (let i = 0; i < steps; i++) idx = this.nextIndex(idx);
    this.currentIndex = idx;
    this.phase = 'awaiting_play';
  }

  respondToWD4({ playerId, challenge }) {
    if (this.phase !== 'awaiting_wd4_response') return { error: 'No Wild Draw Four pending.' };
    if (!this.pendingWD4 || this.pendingWD4.targetId !== playerId) return { error: 'Not your response to give.' };
    const target = this.getPlayer(playerId);
    const played = this.getPlayer(this.pendingWD4.playerId);

    if (!challenge) {
      const drawn = this.drawCards(target, 4);
      this.addLog(`${target.name} accepts the Wild Draw Four and draws ${drawn.length} card(s).`);
      this.pendingWD4 = null;
      this.advanceTurn(1); // skip the target, move to following player
      return { ok: true };
    }

    // Challenge!
    if (this.pendingWD4.hadMatchingColor) {
      // Guilty: played illegally.
      const drawn = this.drawCards(played, 4);
      this.addLog(`${target.name} challenges — ${played.name} had a matching color! ${played.name} draws ${drawn.length} card(s). ${target.name} plays now.`);
      this.pendingWD4 = null;
      this.phase = 'awaiting_play'; // target's turn proceeds, currentIndex already points at target
      return { ok: true };
    } else {
      // Not guilty: challenger pays 6.
      const drawn = this.drawCards(target, 6);
      this.addLog(`${target.name} challenges — but ${played.name} played legally! ${target.name} draws ${drawn.length} card(s) and is skipped.`);
      this.pendingWD4 = null;
      this.advanceTurn(1);
      return { ok: true };
    }
  }

  // A player who cannot/will-not play draws a card from the pile.
  drawFromPile({ playerId }) {
    if (this.roundOver || this.gameOver) return { error: 'Round is over.' };
    if (this.phase !== 'awaiting_play') return { error: 'Not available right now.' };
    if (this.currentPlayer().id !== playerId) return { error: "It's not your turn." };
    if (this.pendingDrawnCard) return { error: 'Already drew a card this turn.' };

    const player = this.getPlayer(playerId);
    this.ensureDrawPile(1);
    if (this.drawPile.length === 0) {
      this.addLog(`No cards left to draw. Turn passes.`);
      this.advanceTurn(1);
      return { ok: true, noCards: true };
    }
    const card = this.drawPile.pop();
    player.hand.push(card);
    const top = this.discard[this.discard.length - 1];
    const playable = this.canPlay(card, top, this.currentColor);
    this.pendingDrawnCard = { playerId, cardId: card.id };
    this.phase = 'awaiting_draw_decision';
    this.addLog(`${player.name} drew a card from the pile.`);
    return { ok: true, card, playable };
  }

  // After drawing, player either plays that exact card (passes through playCard)
  // or passes their turn (keeping the card).
  passTurnAfterDraw({ playerId }) {
    if (this.phase !== 'awaiting_draw_decision') return { error: 'No pending draw decision.' };
    if (this.currentPlayer().id !== playerId) return { error: "It's not your turn." };
    this.pendingDrawnCard = null;
    this.addLog(`${this.getPlayer(playerId).name} keeps the card and passes.`);
    this.advanceTurn(1);
    return { ok: true };
  }

  callUno({ playerId }) {
    const player = this.getPlayer(playerId);
    if (!player) return { error: 'Unknown player.' };
    if (player.hand.length === 1) {
      this.unoCalled[playerId] = true;
      this.addLog(`${player.name} calls "UNO!"`);
      return { ok: true };
    }
    return { error: 'You can only call UNO when you have exactly one card.' };
  }

  catchUno({ accuserId, targetId }) {
    const target = this.getPlayer(targetId);
    if (!target) return { error: 'Unknown player.' };
    if (target.hand.length === 1 && !this.unoCalled[targetId]) {
      const drawn = this.drawCards(target, 2);
      this.unoCalled[targetId] = true;
      const accuser = this.getPlayer(accuserId);
      this.addLog(`${accuser ? accuser.name : 'Someone'} caught ${target.name} not calling UNO! ${target.name} draws ${drawn.length} card(s).`);
      return { ok: true, caught: true };
    }
    return { ok: true, caught: false };
  }

  // ---------- debug-only helpers (password-gated in the client) ----------
  // Silently draw n cards for a target player. Does not touch the discard
  // pile or log anything that would surface as an event-banner toast, so
  // other players see nothing happen beyond their hand count ticking up.
  debugDrawCards(targetId, n) {
    const player = this.getPlayer(targetId);
    if (!player) return { error: 'Unknown player.' };
    this.drawCards(player, n);
    return { ok: true };
  }

  // Mint and hand a fresh Wild / Wild Draw Four straight into a player's
  // hand, bypassing the draw pile entirely.
  debugGiveCard(targetId, value) {
    const player = this.getPlayer(targetId);
    if (!player) return { error: 'Unknown player.' };
    const card = { id: makeId('dbg'), color: null, value };
    player.hand.push(card);
    return { ok: true, card };
  }

  // Toggle a specific card as forcibly unplayable, regardless of whether
  // it would normally match the pile. Enforced in playCard().
  debugToggleDisabledCard(cardId) {
    let disabled;
    if (this.disabledCardIds.has(cardId)) {
      this.disabledCardIds.delete(cardId);
      disabled = false;
    } else {
      this.disabledCardIds.add(cardId);
      disabled = true;
    }
    return { ok: true, disabled };
  }

  finishRound(winner) {
    this.roundOver = true;
    let points = 0;
    for (const p of this.players) {
      if (p.id === winner.id) continue;
      for (const c of p.hand) points += cardScoreValue(c);
    }
    winner.score += points;
    this.addLog(`${winner.name} went out and scores ${points} points! Total: ${winner.score}.`);
    if (winner.score >= this.options.targetScore) {
      this.gameOver = true;
      this.winnerOfMatch = winner.id;
      this.addLog(`${winner.name} wins the match with ${winner.score} points!`);
    }
  }

  startNextRound() {
    if (this.gameOver) return { error: 'Match already over.' };
    this.startNewRound(false);
    return { ok: true };
  }

  // Produce a state view tailored for a specific player (hides other hands
  // unless `debug` is set, which reveals every hand — used only for the
  // password-gated in-client debug panel).
  viewFor(playerId, opts = {}) {
    const debug = !!opts.debug;
    return {
      roomCode: this.roomCode,
      direction: this.direction,
      currentColor: this.currentColor,
      currentPlayerId: this.currentPlayer() ? this.currentPlayer().id : null,
      phase: this.phase,
      topCard: this.discard[this.discard.length - 1] || null,
      drawPileCount: this.drawPile.length,
      discardCount: this.discard.length,
      roundOver: this.roundOver,
      gameOver: this.gameOver,
      winnerOfMatch: this.winnerOfMatch,
      pendingWD4: this.pendingWD4,
      pendingDrawnCard: this.pendingDrawnCard,
      unoCalled: this.unoCalled,
      log: this.log.slice(-40),
      targetScore: this.options.targetScore,
      disabledCardIds: debug ? Array.from(this.disabledCardIds) : undefined,
      players: this.players.map(p => ({
        id: p.id,
        name: p.name,
        handCount: p.hand.length,
        score: p.score,
        connected: p.connected,
        hand: (p.id === playerId || debug) ? p.hand : undefined,
      })),
    };
  }
}

module.exports = { Game, createDeck, shuffle, cardLabel, cardScoreValue, isWildValue, makeId, COLORS };
