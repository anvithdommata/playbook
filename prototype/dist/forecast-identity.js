// Adapter for the verified /api/football normalized Sleeper pts_ppr contract only.
// Retrieval time is never represented as provider issuance time.
export function referenceForecast(player, players, feed, season, week, kind = 'projections', scoring = 'sleeper:pts_ppr') {
 const missing = reason => ({points:null, reason});
 if(scoring !== 'sleeper:pts_ppr') return missing('Scoring mismatch');
 if(!feed) return missing('Football feed unavailable');
 if(feed.provider !== 'ESPN schedule/news; Sleeper PPR stats/projections (unofficial endpoints)') return missing('Unsupported forecast source');
 if(!['projections','actuals'].includes(kind)) return missing('Unsupported metric');
 if(feed.stale) return missing('Football feed stale');
 if(Number(feed.season)!==Number(season)||Number(feed.week)!==Number(week)) return missing('Feed season/week mismatch');
 if(!player?.sleeperId) return missing('Sleeper identity unavailable');
 if(players.filter(p=>String(p.sleeperId||'')===String(player.sleeperId)).length!==1) return missing('Ambiguous catalog identity');
 const rows=(feed[kind]||[]).filter(r=>String(r.id)===String(player.sleeperId));
 if(rows.length!==1) return missing(rows.length?'Ambiguous provider identity':'Provider row unavailable');
 const r=rows[0];
 if(Number(r.season)!==Number(season)||Number(r.week)!==Number(week)) return missing('Row season/week mismatch');
 if(r.position!==player.pos||r.team!==player.team) return missing('Provider context mismatch');
 if(!Number.isFinite(r.points)) return missing('Provider points unavailable');
 return {points:r.points,reason:null,provider:'Sleeper',scoring,issuedAt:r.updatedAt||null,retrievedAt:feed.retrievedAt||null};
}
export function forecastCoverage(lineup, slots, lookup) {
 const rows=Object.keys(slots).map(slot=>{const row=lineup.find(r=>r.slot===slot);return row?lookup(row.player):{points:null}});
 const covered=rows.filter(r=>Number.isFinite(r.points));
 return {total:rows.length&&covered.length===rows.length?covered.reduce((s,r)=>s+r.points,0):null,subtotal:covered.length?covered.reduce((s,r)=>s+r.points,0):null,covered:covered.length,required:rows.length,missing:rows.length-covered.length};
}
export function referenceText(r) {
 return r.reason || `Sleeper pts_ppr reference; updated ${r.issuedAt||'unknown'}; retrieved ${r.retrievedAt||'unknown'}`;
}
export function coverageText(c) {
 return `${c.covered}/${c.required} starting slots covered; ${c.missing} missing${c.missing&&c.subtotal!==null?'; partial subtotal '+c.subtotal.toFixed(1):''}`;
}

// Sleeper injury designation for one player, using the same strict identity rules as
// referenceForecast. Returns null when the feed, week or identity does not match exactly,
// so an unmatched player shows no status rather than a guessed one.
export function injuryStatus(player, players, feed, season, week) {
 if(!feed||feed.stale||Number(feed.season)!==Number(season)||Number(feed.week)!==Number(week)||!player?.sleeperId)return null;
 if(players.filter(p=>String(p.sleeperId||'')===String(player.sleeperId)).length!==1)return null;
 const rows=(feed.projections||[]).filter(r=>String(r.id)===String(player.sleeperId));
 if(rows.length!==1||rows[0].position!==player.pos||rows[0].team!==player.team)return null;
 const status=typeof rows[0].injury==='string'?rows[0].injury.trim():'';
 return status?{status,provider:'Sleeper',asOf:rows[0].updatedAt||feed.retrievedAt||null}:null;
}
