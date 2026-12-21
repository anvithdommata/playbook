const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pts = n => Number.isFinite(n) ? n.toFixed(1) : '—';

export const TEAM_COLORS = {
  ARI: ['#97233F', '#FFB612', '#FFFFFF'],
  ATL: ['#A71930', '#000000', '#FFFFFF'],
  BAL: ['#241773', '#9E7C0C', '#FFFFFF'],
  BUF: ['#00338D', '#C60C30', '#FFFFFF'],
  CAR: ['#0085CA', '#101820', '#FFFFFF'],
  CHI: ['#0B162A', '#C83803', '#FFFFFF'],
  CIN: ['#FB4F14', '#000000', '#FFFFFF'],
  CLE: ['#311D00', '#FF3C00', '#FFFFFF'],
  DAL: ['#003594', '#041E42', '#FFFFFF'],
  DEN: ['#FB4F14', '#002244', '#FFFFFF'],
  DET: ['#0076B6', '#B0B7BC', '#FFFFFF'],
  GB:  ['#203731', '#FFB612', '#FFFFFF'],
  HOU: ['#03202F', '#A71930', '#FFFFFF'],
  IND: ['#002C5F', '#A2AAAD', '#FFFFFF'],
  JAX: ['#006778', '#D7A22A', '#FFFFFF'],
  KC:  ['#E31837', '#FFB81C', '#FFFFFF'],
  LAC: ['#0080C6', '#FFC20E', '#FFFFFF'],
  LAR: ['#003594', '#FFA300', '#FFFFFF'],
  LV:  ['#000000', '#A5ACAF', '#FFFFFF'],
  MIA: ['#008E97', '#FC4C02', '#FFFFFF'],
  MIN: ['#4F2683', '#FFC62F', '#FFFFFF'],
  NE:  ['#002244', '#C60C30', '#FFFFFF'],
  NO:  ['#D3BC8D', '#101820', '#111827'],
  NYG: ['#0B2265', '#A71930', '#FFFFFF'],
  NYJ: ['#125740', '#000000', '#FFFFFF'],
  PHI: ['#004C54', '#A5ACAF', '#FFFFFF'],
  PIT: ['#FFB612', '#101820', '#111827'],
  SEA: ['#002244', '#69BE28', '#FFFFFF'],
  SF:  ['#AA0000', '#B3995D', '#FFFFFF'],
  TB:  ['#D50A0A', '#0A0A08', '#FFFFFF'],
  TEN: ['#0C2340', '#4B92DB', '#FFFFFF'],
  WAS: ['#5A1414', '#FFB612', '#FFFFFF']
};

export function teamPalette(team) {
  const t = String(team || '').toUpperCase().trim();
  return TEAM_COLORS[t] || ['#374151', '#9CA3AF', '#FFFFFF'];
}

// Cached local portrait IDs present in dist/portraits/*.jpg so missing portraits never request a 404.
export const LOCAL_PORTRAITS = new Set(['allen','bigsby','bijan','bowers','chase','cook','darnold','dell','downs','gibbs','jackson','jefferson','mcbride','mooney','otton','reed','shakir','sl_10212','sl_11157','sl_11370','sl_11581','sl_11583','sl_11600','sl_11626','sl_11646','sl_11648','sl_11806','sl_12113','sl_12473','sl_12482','sl_12501','sl_12504','sl_12526','sl_12531','sl_12797','sl_12829','sl_12884','sl_12939','sl_13013','sl_13074','sl_13179','sl_13210','sl_13353','sl_13415','sl_13770','sl_2505','sl_3239','sl_4144','sl_4274','sl_4490','sl_5850','sl_5957','sl_6175','sl_6540','sl_6804','sl_6828','sl_7531','sl_7559','sl_7594','sl_7618','sl_7694','sl_8116','sl_8147','sl_8160','sl_8167','sl_8168','sl_8204','sl_827','sl_9228','sl_9481','sl_9484','wilson']);

export function hasLocalPortrait(id) {
  return typeof id === 'string' && LOCAL_PORTRAITS.has(id);
}

export function localPortraitUrl(id) {
  return hasLocalPortrait(id) ? `portraits/${esc(id)}.jpg` : null;
}

export function formatStatsBreakdown(stats) {
  if (!stats || typeof stats !== 'object') return '';
  const items = [];
  if (stats.passYards || stats.passTD || stats.interceptions) {
    items.push(`Passing: ${stats.passYards || 0} yds, ${stats.passTD || 0} TD${stats.interceptions ? `, ${stats.interceptions} INT` : ''}`);
  }
  if (stats.rushYards || stats.rushTD) {
    items.push(`Rushing: ${stats.rushYards || 0} yds, ${stats.rushTD || 0} TD`);
  }
  if (stats.receptions || stats.receiveYards || stats.receiveTD) {
    items.push(`Receiving: ${stats.receptions || 0} rec, ${stats.receiveYards || 0} yds, ${stats.receiveTD || 0} TD`);
  }
  if (stats.twoPoint) items.push(`2PT: ${stats.twoPoint}`);
  if (stats.fumblesLost) items.push(`Fumbles lost: ${stats.fumblesLost}`);
  if (!items.length) return '<p class="player-stats-empty">No active stats recorded for this week.</p>';
  return `<div class="player-stats-breakdown">${items.map(text => `<span class="player-stat-pill">${esc(text)}</span>`).join('')}</div>`;
}

export function playerHistory(season,id){return Object.entries(season?.playerScores||{}).filter(([,scores])=>Number.isFinite(scores[id])).map(([week,scores])=>({week:Number(week),points:scores[id],stats:season?.playerStats?.[week]?.[id],source:season?.imports?.find(i=>Number(i.week)===Number(week))})).sort((a,b)=>a.week-b.week)}
export {openPlayerCard} from './player-card-controller.js';
