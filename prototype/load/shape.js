// Shape of the seeded data. Shared by the seeder (Node) and the load test (k6), so both agree on IDs.
export const LEAGUES = 830, TEAMS = 12, USERS = 10000, DONE_WEEKS = 10, WEEKS = 14;
export const pad = (n, w = 5) => String(n).padStart(w, '0');
export const userId = n => 'u' + pad(n);
export const leagueId = n => 'l' + pad(n);
// Test-only session token. It only works against a seeded test database.
export const token = n => 'feed' + pad(n, 12);
export const leagueOf = n => Math.floor(n / TEAMS);
export const POOL = { QB: 75, RB: 165, WR: 240, TE: 120 };
export const PER_TEAM = { QB: 2, RB: 5, WR: 6, TE: 3 };
export const player = (pos, i) => pos.toLowerCase() + pad(i, 3);
export function rosterOf(team) {
  const out = {};
  for (const pos of Object.keys(PER_TEAM)) out[pos] = Array.from({ length: PER_TEAM[pos] }, (_, i) => player(pos, i * TEAMS + team));
  return out;
}
// Two valid lineups, so repeated saves really change rows.
export function lineupOf(team, alt = 0) {
  const r = rosterOf(team);
  return [['QB', r.QB[alt]], ['RB1', r.RB[0]], ['RB2', r.RB[1 + alt]], ['WR1', r.WR[0]], ['WR2', r.WR[1 + alt]], ['TE', r.TE[alt]], ['FLEX', r.WR[4]]]
    .map(([slot, player]) => ({ slot, player }));
}
export function freeAgent(k) {
  const all = [];
  for (const pos of Object.keys(POOL)) for (let i = PER_TEAM[pos] * TEAMS; i < POOL[pos]; i++) all.push(player(pos, i));
  return all[k % all.length];
}
export const FREE_AGENTS = Object.keys(POOL).reduce((n, p) => n + POOL[p] - PER_TEAM[p] * TEAMS, 0);
