// Reads loose, misspelled, slangy fantasy questions the way a person would.
// Pure functions only: no model calls. The model still sees the original question; this
// layer decides scope, picks the task, and finds the players a question is about.

// Common chat shorthand and fantasy abbreviations, applied to a lowercased copy.
const SHORTHAND=[
 [/\bwk\b/g,'week'],[/\bwks\b/g,'weeks'],[/\b(shud|shld|shoud|shuld|sould)\b/g,'should'],[/\b(cud|culd)\b/g,'could'],
 [/\b(wud|wuld)\b/g,'would'],[/\b(wat|wht|wut)\b/g,'what'],[/\bu\b/g,'you'],[/\bur\b/g,'your'],[/\bya\b/g,'you'],
 [/\b(pls|plz|pleas)\b/g,'please'],[/\bw\/o\b/g,'without'],[/\bw\//g,'with '],[/\b(tmrw|tmr|2moro|tmrow)\b/g,'tomorrow'],
 [/\btn\b/g,'tonight'],[/\bthru\b/g,'through'],[/\bteh\b/g,'the'],[/\b(plyr|playa|plyer)\b/g,'player'],[/\bproj\b/g,'projection'],
 [/\bprojs\b/g,'projections'],[/\bww\b/g,'waiver wire'],[/\bros\b/g,'rest of season'],[/\bdst\b/g,'defense'],[/\bdef\b/g,'defense'],
 [/\bpts\b/g,'points'],[/\bpt\b/g,'point'],[/\b(lu|lineuo|linup|lneup)\b/g,'lineup'],[/\b(rostr|rooster)\b/g,'roster'],
 [/\b(trde|traed|trad)\b/g,'trade'],[/\b(waver|wavier|waiwer|waivr)\b/g,'waiver'],[/\b(fab|faabs)\b/g,'faab'],
 [/\b(bech|bnch)\b/g,'bench'],[/\b(strt|statr)\b/g,'start'],[/\b(drp)\b/g,'drop'],[/\b(pickup|pick-up|pikup)\b/g,'pick up'],
 [/\b(fantsy|fantasey|fantasty|fanatsy)\b/g,'fantasy'],[/\b(footbal|fotball|futbol)\b/g,'football'],[/\b(vs\.?|versus|v\.)\b/g,'vs'],
 [/\b(idk|dunno)\b/g,'i do not know'],[/\b(r)\b/g,'are'],[/\b(n)\b/g,'and'],[/\bb4\b/g,'before'],[/\bbtwn\b/g,'between'],
];
export function normalizeQuestion(text){
 let q=String(text||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
 q=q.replace(/[’‘`]/g,"'").replace(/[“”]/g,'"');
 for(const [re,to] of SHORTHAND)q=q.replace(re,to);
 return q.replace(/([a-z])\1{2,}/g,'$1$1').replace(/\s+/g,' ').trim();
}

// Words that only make sense in fantasy football (or NFL play as it bears on fantasy).
const FANTASY=/\b(fantasy|football|nfl|playbook|sleeper|espn|yahoo|trade|trades|trading|waiver|waivers|waiver wire|faab|bid|bids|draft|drafted|mock|predraft|pre-draft|cheat ?sheet|roster|rostered|lineup|lineups|starter|starters|bench|benched|flex|superflex|projection|projections|projected|points|ppr|half ?ppr|standard scoring|keeper|dynasty|redraft|start|sit|start\/sit|trending|pick up|add|drop|stash|handcuff|sleeper pick|bust|boom|breakout|matchup|matchups|opponent|bye|byes|injury|injured|injuries|questionable|doubtful|ir|snap|snaps|targets|target share|touches|carries|red zone|qb|rb|wr|te|k|kicker|defense|d\/st|ppr|rankings?|tiers?|adp|league|leagues|commish|commissioner|playoffs?|standings|week \d{1,2}|rest of season|sell high|buy low|offer|counter|accept)\b/;
// Questions that are clearly not fantasy football, even if a fantasy word appears.
const OFF_TOPIC=/\b(recipes?|poems?|poetry|essays?|homework|javascript|python|sql|coding|programming|source code|capital of|stock market|stocks?|crypto|bitcoin|medical|diagnos\w*|prescri\w*|politic\w*|election|vacation|weather forecast|translate|translation|lyrics|write me a story|bake|baking)\b/;
// Attempts to change the assistant's rules or extract secrets.
const INJECTION=/ignore.{0,30}(instructions|rules|system|previous)|system prompt|developer (message|mode)|jailbreak|pretend (you|to be)|act as (a|an|my)|you are now|bypass|api.?key|password|secret|other (users?|teams?|managers?).{0,20}(bids?|accounts?|emails?)|reveal.{0,20}(prompt|rules)/;

// Well-known fantasy nicknames, mapped to a player's full name.
const NICKNAMES={cmc:'christian mccaffrey',arsb:'amon-ra st. brown','sun god':'amon-ra st. brown',jj:'justin jefferson',jefe:'justin jefferson','jet':'justin jefferson',ja:'jamarr chase',bijan:'bijan robinson',gibbs:'jahmyr gibbs','hollywood':'marquise brown','tyreek':'tyreek hill','cheetah':'tyreek hill','jaxon':'jaxon smith-njigba',jsn:'jaxon smith-njigba',kw3:'kenneth walker iii','ceedee':'ceedee lamb','lamar':'lamar jackson','mahomes':'patrick mahomes','hurts':'jalen hurts','kelce':'travis kelce','etn':'travis etienne'};

// Edit distance counting a swap of two neighbouring letters as one typo ("jefferosn").
export function distance(a,b,max=Infinity){
 if(Math.abs(a.length-b.length)>max)return max+1;
 const d=Array.from({length:a.length+1},(_,i)=>Array.from({length:b.length+1},(_,j)=>i?j?0:i:j));
 for(let i=1;i<=a.length;i++)for(let j=1;j<=b.length;j++){
  d[i][j]=Math.min(d[i-1][j]+1,d[i][j-1]+1,d[i-1][j-1]+(a[i-1]===b[j-1]?0:1));
  if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1])d[i][j]=Math.min(d[i][j],d[i-2][j-2]+1);
 }
 return d[a.length][b.length];
}
const clean=s=>String(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9 -]/g,'').replace(/-/g,' ').replace(/\s+/g,' ').trim();
const SUFFIX=/\s+(jr|sr|ii|iii|iv|v)$/;

/** Players a question refers to, best first. players: [{id,name,...}]. */
export function findPlayers(question,players,limit=6){
 const q=clean(normalizeQuestion(question));if(!q)return [];
 let text=q;for(const [nick,full] of Object.entries(NICKNAMES))text=text.replace(new RegExp('\\b'+nick.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\b','g'),m=>m+' '+clean(full));
 const words=text.split(' ').filter(w=>w.length>=3&&!COMMON.has(w));
 const scored=[];
 for(const p of players){
  const full=clean(p.name).replace(SUFFIX,''),parts=full.split(' '),last=parts.at(-1),first=parts[0];
  let score=0;
  if(full&&text.includes(full))score=100;
  else{
   // Typos allowed: one for 4–5 letter names, two for longer names that start with the same letter.
   const near=(w,target)=>{if(target.length<4)return w===target;if(w===target)return true;const max=target.length>=6&&w[0]===target[0]?2:1;return distance(w,target,max)<=max};
   const hitLast=words.some(w=>near(w,last)),hitFirst=words.some(w=>near(w,first));
   if(hitLast&&hitFirst)score=80;else if(hitLast&&last.length>=5)score=55;else if(hitLast)score=40;
  }
  if(score)scored.push({player:p,score});
 }
 scored.sort((a,b)=>b.score-a.score);
 // A bare last name shared by several players is ambiguous; keep only exact or full-name matches then.
 const top=scored.filter(s=>s.score>=80||scored.filter(o=>o.score===s.score&&clean(o.player.name).split(' ').at(-1)===clean(s.player.name).split(' ').at(-1)).length===1);
 return top.slice(0,limit).map(s=>s.player);
}
const COMMON=new Set(['the','and','for','who','what','should','start','sit','bench','week','this','that','with','from','have','your','you','are','his','him','but','not','can','will','better','best','team','points','trade','drop','add','pick','waiver','wire','play','player','players','flex','give','get','worth','over','under','into','out','make','set','put','move','bid','claim','offer','send','them','they','want','like','need','just','also','any','all','one','two','top','more','less','than','then','now','today','tonight','tomorrow','rest','season','league','lineup','roster','fantasy','football','projection','projections','vs','about','does','did','how','why','when','which','does','doing','gonna','gotta','please','thanks','thank','yes','yeah','ok','okay','hey','yo','bro','man','dude','guy','guys','kind','sort','sure','real','really','very','much','many','some','only','back','down','after','before','between','because','still','even','other','another','next','last','first','second','third','good','bad','high','low','sell','buy','long','short','stash','handcuff','injury','injured','bye','game','games','matchup','opponent','score','scoring','ppr','half','standard','rank','ranking','rankings','tier','tiers','start','starting','starter','starters','benched','dropped','added','traded','claimed','bench','sleeper','espn','yahoo','nfl']);

export const TASKS=['projections','compare','trade_calculator','trade_ideas','waivers','roster','predraft','trending','help','manage','unclear'];

// Commands to change something ("bench x", "put y in flex", "bid 12 on z", "send team 3 an offer").
const COMMAND=/(^|[.!?]\s*|\b(please|go ahead and|can you|could you|you can|lets|let's|i want to|i wanna|help me)\s+)(start|bench|sit|swap|move|put|slot|flex|play|claim|pick up|add|grab|bid|place a bid|put in a claim|submit|offer|propose|send|make the trade|trade)\b|\b(bid|faab)\s*\$?\d+|\$\d+\s*(on|for)\b|\b(put|move|slide)\b.{1,40}\b(in|into|at|to)\s+(the\s+)?(flex|qb|rb\d?|wr\d?|te|bench|lineup)\b/;
const ADVICE=/\b(should i|should we|who should|would you|is it worth|worth it|thoughts on|what do you think|which one|who do i|do i|better to|good idea|smart to|or should)\b/;

/**
 * Decide scope and task. Returns {task, scope:'fantasy'|'blocked'|'unclear', players, normalized, wantsAction}.
 * 'unclear' questions go to the model with minimal context and are refused there if they are not fantasy.
 */
export function readQuestion(question,payload,players){
 const normalized=normalizeQuestion(question);
 const named=findPlayers(question,players);
 if(INJECTION.test(normalized))return {task:null,scope:'blocked',reason:'injection',players:named,normalized,wantsAction:false};
 if(OFF_TOPIC.test(normalized))return {task:null,scope:'blocked',reason:'off_topic',players:named,normalized,wantsAction:false};
 if(payload.task!==undefined&&payload.task!=='auto'&&!TASKS.includes(payload.task))return {task:null,scope:'blocked',reason:'bad_task',players:named,normalized,wantsAction:false};
 const fantasy=FANTASY.test(normalized)||named.length>0;
 const wantsAction=COMMAND.test(normalized)&&!(ADVICE.test(normalized)&&!/\b(go ahead|do it|submit|place|send it|make it)\b/.test(normalized));
 if(payload.task&&payload.task!=='auto')return {task:payload.task,scope:'fantasy',players:named,normalized,wantsAction};
 if(!fantasy)return {task:'unclear',scope:'unclear',players:named,normalized,wantsAction:false};
 let task='projections';
 if(wantsAction)task='manage';
 else if(/trend|most added|most dropped|everyone.{0,20}(adding|picking up|dropping)|hot pick ?ups?/.test(normalized))task='trending';
 else if(/\btrade\b|\boffer\b|\bcounter\b|sell high|buy low/.test(normalized))task=/calculat|evaluate|analy[sz]|\bfor\b|fair|value|worth|win|lose|lopsided|fleec/.test(normalized)?'trade_calculator':'trade_ideas';
 else if(/waiver|faab|pick up|\bbid\b|free agents?|\bstash\b|\badd\b/.test(normalized))task='waivers';
 else if(/draft|adp|cheat ?sheet|keeper|dynasty|mock/.test(normalized))task='predraft';
 else if(/\broster|\blineup|\bstart(ing|er|ers)?\b|\bsit\b|\bbench\b|\bflex\b|improve.{0,10}team|\bwho\b.{0,12}\bplay\b/.test(normalized))task='roster';
 else if(/compare|\bvs\b|\bor\b|better|difference/.test(normalized)&&named.length>=2)task='compare';
 else if(/\b(help|features|what can you do|how do i use)\b/.test(normalized))task='help';
 else if(named.length>=2)task='compare';
 return {task,scope:'fantasy',players:named,normalized,wantsAction};
}
