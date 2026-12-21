import {importedSampleCatalog as catalog} from './sample-catalog.js';

export const TEAM_FIXTURE_VERSION='user-12ppr-screenshot-v1';
export const LEAGUE_SLOTS=['QB','RB','RB','WR','WR','TE','FLEX','D/ST','K'];
export const LEAGUE_FORMAT={
 teams:12,
 scoring:'PPR',
 kicker:true,
 defense:true,
 startingSlots:{
  QB:['QB'],
  RB1:['RB'],
  RB2:['RB'],
  WR1:['WR'],
  WR2:['WR'],
  TE:['TE'],
  FLEX:['RB','WR','TE'],
  DEF:['DEF'],
  K:['K']
 }
};

export const USER_STARTERS=[
 'sl_6804',       // QB: Jordan Love (GB)
 'bijan',         // RB: Bijan Robinson (ATL) Q
 'sl_9506',       // RB: Sean Tucker (TB)
 'sl_8167',       // WR: Christian Watson (GB)
 'sl_11632',      // WR: Malik Nabers (NYG)
 'bowers',        // TE: Brock Bowers (LV)
 'sl_13279',      // FLEX: Carnell Tate (TEN) Q
 'fx_def_kc',     // D/ST: Chiefs D/ST (KC)
 'fx_k_reichard'  // K: Will Reichard (MIN)
];

// Ground-truth values supplied by the user's screenshot. Week is not stated in the screenshot.
// Points/stat lines/game states are labeled "From your screenshot"; second number is "Host proj. (screenshot)".
export const SCREENSHOT_PLAYERS={
 sl_6804:{
  slot:'QB',actual:27.3,hostProjection:20.28,
  gameState:'final',gameText:'vs MIA 28-7 Final',statLine:'215 YDS, 3 TOT TD',
  injury:null,source:'From your screenshot'
 },
 bijan:{
  slot:'RB',actual:11.5,hostProjection:18.87,
  gameState:'final',gameText:'@WSH 22-21 Final',statLine:'68 YDS, FUM',
  injury:{status:'Q',label:'Questionable',source:'From your screenshot'},source:'From your screenshot'
 },
 sl_9506:{
  slot:'RB',actual:21.3,hostProjection:15.53,
  gameState:'final',gameText:'vs NO 20-32 Final',statLine:'93 YDS, 2 TD',
  injury:null,source:'From your screenshot'
 },
 sl_8167:{
  slot:'WR',actual:17.6,hostProjection:16.62,
  gameState:'final',gameText:'vs MIA 28-7 Final',statLine:'6 REC, 56 YDS, TD',
  injury:null,source:'From your screenshot'
 },
 sl_11632:{
  slot:'WR',actual:21.4,hostProjection:13.67,
  gameState:'final',gameText:'vs CLE 21-13 Final',statLine:'6 REC, 94 YDS, TD',
  injury:null,source:'From your screenshot'
 },
 bowers:{
  slot:'TE',actual:20.0,hostProjection:13.39,
  gameState:'final',gameText:'vs DEN 30-31 Final',statLine:'9 REC, 110 YDS',
  injury:null,source:'From your screenshot'
 },
 sl_13279:{
  slot:'FLEX',actual:5.1,hostProjection:16.84,
  gameState:'final',gameText:'vs IND 20-14 Final',statLine:'3 REC, 21 YDS',
  injury:{status:'Q',label:'Questionable',source:'From your screenshot'},source:'From your screenshot'
 },
 fx_def_kc:{
  slot:'D/ST',actual:null,hostProjection:8.34,
  gameState:'scheduled',gameText:'vs NE Mon 8:15 PM',statLine:'Not played',
  injury:null,source:'From your screenshot'
 },
 fx_k_reichard:{
  slot:'K',actual:0.0,hostProjection:8.49,
  gameState:'in',gameText:'DET 6-3, 3:27 1st',statLine:'0/0 FG, 0/0 XP',
  injury:null,source:'From your screenshot'
 }
};

// 11 fictional league teams built strictly from existing catalog players with zero duplicates
// across all 12 teams and no overlap with the user's 9 starters. D/ST and K slots stay null
// (not supplied in catalog) so no Sleeper IDs are ever fabricated.
const FICTIONAL_TEAMS_SPEC=[
 {code:'F4F',name:'Fourth & Forever',offense:['allen','gibbs','sl_8138','jefferson','sl_9493','mcbride','sl_11635']},
 {code:'RZR',name:'Red Zone Regulars',offense:['jackson','sl_4866','sl_8150','chase','sl_7569','sl_4217','sl_9997']},
 {code:'SSC',name:'Sunday Scaries',offense:['sl_6904','sl_8155','sl_9226','sl_6786','sl_5859','sl_10859','sl_9488']},
 {code:'TGL',name:'The Goal Line',offense:['sl_6770','sl_3198','sl_6813','sl_7547','wilson','sl_1466','sl_8144']},
 {code:'BWB',name:'Bye Week Bandits',offense:['sl_4046','sl_5850','sl_8151','sl_8112','sl_11631','sl_5012','sl_5846']},
 {code:'PKP',name:'Pocket Presence',offense:['sl_11566','sl_4035','sl_12527','sl_6801','sl_7525','sl_4033','sl_2216']},
 {code:'TWC',name:'The Waiver Club',offense:['sl_9758','sl_7594','sl_11584','sl_4983','sl_5927','sl_8110','sl_2133']},
 {code:'TMD',name:'Two Minute Drill',offense:['sl_8183','sl_5892','sl_9224','reed','sl_8137','sl_10236','sl_4039']},
 {code:'NPI',name:'No Punt Intended',offense:['sl_4892','sl_4199','sl_5967','sl_11628','sl_11620','sl_4066','sl_7543']},
 {code:'EZO',name:'End Zone Office',offense:['sl_3294','sl_8136','sl_6790','shakir','downs','sl_9484','sl_8205']},
 {code:'GRU',name:'Gridiron Union',offense:['sl_6797','sl_7611','sl_7588','mooney','sl_8142','sl_5022','sl_12507']}
];

const catalogIds=new Set(catalog.map(p=>p.id));
for(const id of USER_STARTERS){
 if(!catalogIds.has(id))throw Error(`Missing user starter in sample catalog: ${id}`);
}
for(const t of FICTIONAL_TEAMS_SPEC){
 for(const id of t.offense){
  if(!catalogIds.has(id))throw Error(`Missing fictional team player in sample catalog: ${id}`);
 }
}

export const leagueTeams=[
 {
  id:0,
  team:'YOU',
  code:'YOU',
  name:'Your Team',
  fictional:false,
  benchSupplied:false,
  roster:[...USER_STARTERS],
  starters:[...USER_STARTERS],
  points:null
 },
 ...FICTIONAL_TEAMS_SPEC.map((spec,i)=>({
  id:i+1,
  team:spec.code,
  code:spec.code,
  name:spec.name,
  fictional:true,
  benchSupplied:false,
  roster:[...spec.offense],
  starters:[...spec.offense,null,null],
  points:null
 }))
];

export const teamFixtures=Object.fromEntries(leagueTeams.map(t=>[t.code,t]));

// Single source of truth for active sample-league ownership across Players table,
// Available-only filter, Player card, and Transactions free-agent pool.
export function sampleLeagueMembers(league,practice=null){
 const teams=league?.leagueTeams||leagueTeams;
 const oppCode=practice?.opponentCode||league?.opponentCode;
 return teams.map(t=>({
  id:t.id===0?'sample':'sample-'+t.code,
  code:t.code,
  name:t.name,
  label:t.fictional?`${t.name} (fictional)`:t.name,
  fictional:Boolean(t.fictional),
  isUser:t.id===0,
  roster:t.id===0
   ?[...(practice?.roster||league?.roster||t.roster)]
   :(t.code===oppCode&&Array.isArray(practice?.other)?[...practice.other]:[...t.roster])
 }));
}

export function samplePlayerOwner(id,league,practice=null){
 return sampleLeagueMembers(league,practice).find(m=>m.roster.includes(id))||null;
}

function makeLeagueEntry(opponentIndex,label){
 const own=leagueTeams[0],other=leagueTeams[opponentIndex];
 return {
  team:own.code,
  name:label,
  leagueName:'12-Team PPR League',
  teamName:own.name,
  teams:12,
  scoring:'PPR',
  weekNotStated:true,
  format:LEAGUE_FORMAT,
  roster:[...own.roster],
  starters:[...own.starters],
  benchSupplied:false,
  opponent:other.name,
  opponentCode:other.code,
  opponentFictional:true,
  opponentProjection:null,
  opponentRoster:[...other.roster],
  opponentStarters:[...other.starters],
  leagueTeams,
  screenshotPlayers:SCREENSHOT_PLAYERS,
  fixtureVersion:TEAM_FIXTURE_VERSION
 };
}

// Historical selector keys ('syndicate', 'dynasty') remain compatible with the shared navigation shell.
export const sampleLeagues={
 syndicate:makeLeagueEntry(1,'12-Team PPR · Your Team'),
 dynasty:makeLeagueEntry(2,'12-Team PPR · Alt Opponent')
};

export function teamSeason(league){
 const teams=leagueTeams.map(t=>({
  id:t.id,
  code:t.code,
  name:t.name,
  fictional:t.fictional,
  wins:0,
  losses:0,
  ties:0,
  pf:0,
  pa:0,
  played:0,
  results:[],
  faab:100
 }));
 const oppId=leagueTeams.find(t=>t.code===league.opponentCode)?.id??1;
 const others=teams.filter(t=>t.id!==0&&t.id!==oppId).map(t=>t.id);
 const basePairs=[[0,oppId]];
 for(let i=0;i<others.length;i+=2)basePairs.push([others[i],others[i+1]]);
 return {
  fixtureVersion:TEAM_FIXTURE_VERSION,
  weekNotStated:true,
  scoring:'PPR',
  teamCode:league.team,
  opponentCode:league.opponentCode,
  opponentFictional:true,
  slots:LEAGUE_FORMAT.startingSlots,
  screenshotPlayers:SCREENSHOT_PLAYERS,
  teams,
  weeks:Array.from({length:7},(_,i)=>({
   week:i+1,
   lineup:[...league.starters],
   opponentLineup:[...league.opponentStarters],
   points:{},
   games:basePairs.map(([a,b])=>({a,b,home:null,away:null}))
  })),
  transactions:[],
  completedWeek:7
 };
}
