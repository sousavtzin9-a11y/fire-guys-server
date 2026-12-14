// Partida 2v2 no servidor: 2 times de 2, 3 rounds (quem vence 2 rounds ganha).
// Cada round: compra (com botão PRONTO) -> área presa de 8 s -> combate até um time acabar.
const ROUNDS = 3, WIN_ROUNDS = 2;
const BUY_MAX_S = 15;   // tempo máximo da loja (se alguém não apertar PRONTO)
const FREEZE_S = 8;     // tempo preso na área de nascimento antes de liberar
const FIGHT_MAX_S = 120;

class Duel2v2 {
  // players: [{token, team: 0|1, name, bot}]
  constructor(players, onEvent = () => {}) {
    this.players = players.map(p => ({ ...p, alive: true, ready: false, kills: 0 }));
    this.emit = onEvent;
    this.score = [0, 0];
    this.round = 0;          // 1..3 quando a partida está rolando
    this.phase = 'idle';     // buy | freeze | fight | over
    this.t = 0;
    this.winner = null;
    this.startRound();
  }
  team(t) { return this.players.filter(p => p.team === t); }
  // humanos vivos e bots: o bot fica pronto sozinho
  startRound() {
    this.round++;
    this.phase = 'buy';
    this.t = 0;
    for (const p of this.players) { p.alive = true; p.ready = p.bot; }
    this.emit({ t: 'round', round: this.round, score: this.score.slice(), phase: 'buy' });
    this.checkReady();
  }
  // o jogador apertou PRONTO na loja
  ready(token) {
    if (this.phase !== 'buy') return false;
    const p = this.players.find(x => x.token === token && !x.bot);
    if (!p) return false;
    p.ready = true;
    this.checkReady();
    return true;
  }
  checkReady() {
    if (this.phase === 'buy' && this.players.every(p => p.ready)) this.beginFreeze();
  }
  beginFreeze() {
    this.phase = 'freeze';
    this.t = 0;
    this.emit({ t: 'freeze', round: this.round, seconds: FREEZE_S });
  }
  beginFight() {
    this.phase = 'fight';
    this.t = 0;
    this.emit({ t: 'fight', round: this.round });
  }
  kill(fromToken, targetToken) {
    if (this.phase !== 'fight') return false;
    const v = this.players.find(p => p.token === targetToken);
    const k = this.players.find(p => p.token === fromToken);
    if (!v || !v.alive) return false;
    v.alive = false;
    if (k && k.team !== v.team) k.kills++;
    this.emit({ t: 'kill', from: fromToken, target: targetToken });
    this.checkRoundEnd();
    return true;
  }
  checkRoundEnd() {
    const alive = [0, 1].map(t => this.team(t).filter(p => p.alive).length);
    if (alive[0] === 0 || alive[1] === 0) {
      const winTeam = alive[0] > 0 ? 0 : 1;
      this.score[winTeam]++;
      this.emit({ t: 'roundEnd', round: this.round, winner: winTeam, score: this.score.slice() });
      if (this.score[winTeam] >= WIN_ROUNDS || this.round >= ROUNDS) return this.endMatch();
      this.startRound();
    }
  }
  endMatch() {
    this.phase = 'over';
    this.winner = this.score[0] === this.score[1] ? null : (this.score[0] > this.score[1] ? 0 : 1);
    this.emit({ t: 'matchEnd', winner: this.winner, score: this.score.slice() });
  }
  // tempo passa (chamado a cada 100 ms)
  tick(dt) {
    this.t += dt;
    if (this.phase === 'buy' && this.t >= BUY_MAX_S) {
      for (const p of this.players) p.ready = true;   // quem não apertou PRONTO fica pronto
      this.beginFreeze();
    } else if (this.phase === 'freeze' && this.t >= FREEZE_S) {
      this.beginFight();
    } else if (this.phase === 'fight' && this.t >= FIGHT_MAX_S) {
      // tempo acabou: o time com mais jogadores vivos vence o round (empate = ninguém)
      const a = this.team(0).filter(p => p.alive).length, b = this.team(1).filter(p => p.alive).length;
      if (a !== b) { this.players.forEach(p => { if (p.team !== (a > b ? 0 : 1)) p.alive = false; }); this.checkRoundEnd(); }
      else { this.emit({ t: 'roundEnd', round: this.round, winner: null, score: this.score.slice() }); this.startRound(); } // empate: ninguém pontua
    }
  }
}

module.exports = { Duel2v2, ROUNDS, WIN_ROUNDS, BUY_MAX_S, FREEZE_S };
