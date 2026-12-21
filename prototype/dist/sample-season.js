// Reproducible fictional season. No NFL results or private model outputs are used.
export function makeSeason(key, count, players, homeRoster, homeStarters) {
 let seed=key==='syndicate'?7319:19427;
 const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
 const names=['Your Team','Fourth & Forever','Red Zone Regulars','Sunday Scaries','The Goal Line','Bye Week Bandits','Pocket Presence','The Waiver Club','Two Minute Drill','No Punt Intended','End Zone Office','Gridiron Union'];
 if(key==='dynasty')names[1]='The Rebuilders';
 const teams=names.slice(0,count).map((name,id)=>({id,name,wins:0,losses:0,pf:0,pa:0,results:[],faab:100}));
 const opponent=players.filter(p=>!homeRoster.includes(p.id));
 const slots=['QB','RB','RB','WR','WR','TE','FLEX'];
 const opponentLineup=[];
 for(const slot of slots){const choices=opponent.filter(p=>!opponentLineup.includes(p.id)&&(slot==='FLEX'?['RB','WR','TE'].includes(p.pos):p.pos===slot));if(choices.length)opponentLineup.push(choices[Math.floor(random()*choices.length)].id)}
 const weeks=[];
 for(let week=1;week<=7;week++){
  const lineup=homeStarters.slice();const flex=players.filter(p=>homeRoster.includes(p.id)&&!lineup.slice(0,6).includes(p.id)&&['RB','WR','TE'].includes(p.pos));lineup[6]=flex[Math.floor(random()*flex.length)].id;
  const points=Object.fromEntries(players.map(p=>[p.id,Math.round(Math.max(0,p.projection*(.35+random()*1.25))*10)/10]));
  const scores=teams.map(()=>Math.round((75+random()*95)*10)/10);
  scores[0]=Math.round(lineup.reduce((s,id)=>s+points[id],0)*10)/10;scores[1]=Math.round(opponentLineup.reduce((s,id)=>s+points[id],0)*10)/10;
  // Circle schedule: one game per team per week, with the featured matchup in Week 7.
  const ring=Array.from({length:count},(_,i)=>i);for(let r=0;r<(week===7?0:week);r++)ring.splice(1,0,ring.pop());
  const pairs=week===7?Array.from({length:count/2},(_,i)=>[i*2,i*2+1]):Array.from({length:count/2},(_,i)=>[ring[i],ring[count-1-i]]);
  const games=pairs.map(([a,b])=>{if(scores[a]===scores[b])scores[b]+=0.1;const game={a,b,home:Math.round(scores[a]*10)/10,away:Math.round(scores[b]*10)/10};for(const [id,other]of [[a,b],[b,a]]){const t=teams[id],won=scores[id]>scores[other];t.wins+=Number(won);t.losses+=Number(!won);t.pf+=scores[id];t.pa+=scores[other];t.results.push(won?'W':'L')}return game});
  weeks.push({week,lineup,opponentLineup,points,games});
 }
 const transactions=Array.from({length:14},(_,i)=>{const team=teams[Math.floor(random()*count)],bid=1+Math.floor(random()*12);team.faab-=bid;return {week:1+Math.floor(i/2),team:team.name,type:'FAAB award',player:players[Math.floor(random()*players.length)].name,bid}});
 return {teams,weeks,transactions,standings:[...teams].sort((a,b)=>b.wins-a.wins||b.pf-a.pf),completedWeek:7};
}

// Recalculate only the editable home team; all other supplied fictional scores stay frozen.
export function practiceSeason(base, workspace, players, week) {
 const expected=base.slots?Object.keys(base.slots).length:7;
 const sum=(ids,metric)=>{const values=ids.map(metric);return values.length===expected&&values.every(Number.isFinite)?Math.round(values.reduce((a,b)=>a+b,0)*10)/10:null;};
 const teams=base.teams.map(t=>({...t,wins:0,losses:0,ties:0,pf:0,pa:0,played:0}));
 let incomplete=0;
 const weeks=base.weeks.map(w=>{
  const lineup=workspace.weeks?.[w.week]||w.lineup;
  const score=sum(lineup,id=>w.points[id]);
  const games=w.games.map(g=>g.a===0?{...g,home:score}:g.b===0?{...g,away:score}:{...g});
  for(const g of games){if(!Number.isFinite(g.home)||!Number.isFinite(g.away)){incomplete++;continue;}
   for(const [id,own,opp] of [[g.a,g.home,g.away],[g.b,g.away,g.home]]){const t=teams[id];t.played++;t.pf+=own;t.pa+=opp;t.wins+=Number(own>opp);t.losses+=Number(own<opp);t.ties+=Number(own===opp);}
  }
  return {...w,lineup,games,score};
 });
 const lineup=workspace.weeks?.[week]||workspace.lineup;
 const metric=id=>players.find(p=>p.id===id)?.projection;
 const current=weeks.find(w=>w.week===week);
 const game=current?.games.find(g=>g.a===0||g.b===0);
 const opponent=Array.isArray(workspace.opponentStarters)&&workspace.opponentStarters.length?workspace.opponentStarters:(current?.opponentLineup||base.weeks.at(-1).opponentLineup);
 return {
  teams,weeks,incomplete,opponentLineup:opponent,standings:[...teams].sort((a,b)=>b.wins-a.wins||b.pf-a.pf),lineup,
  values:lineup.map(id=>current?current.points[id]:metric(id)),
  home:current?current.score:sum(lineup,metric),away:game?(game.a===0?game.away:game.home):sum(opponent,metric),
  opponent:game?teams[game.a===0?game.b:game.a].name:teams[1].name,final:!!current,
  weekNotStated:!!base.weekNotStated,
  slots:base.slots||null,
  screenshotPlayers:base.screenshotPlayers||null,
  teamCode:base.teamCode||null,
  opponentCode:base.opponentCode||null,
  opponentFictional:!!base.opponentFictional,
  scoring:base.scoring||'PPR'
 };
}
