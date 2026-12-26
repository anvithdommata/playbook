// Explicit lifecycles for persisted league records.
// Status strings are exactly what the database stores, so no migration is needed.
// Every status write goes through next(): an event that is not listed for the
// current status is rejected instead of silently writing an impossible state.

export const DRAFT={
 ACTIVE:{pick:'ACTIVE',finish:'COMPLETE',pause:'PAUSED',stall:'STALLED'},
 STALLED:{pause:'PAUSED'},
 PAUSED:{resume:'ACTIVE',undo:'PAUSED'},
 COMPLETE:{}
};
export const CLAIM={
 PENDING:{edit:'PENDING',win:'WON',lose:'LOST',cancel:'CANCELLED'},
 WON:{},LOST:{},CANCELLED:{}
};
// EXPIRED is never stored: a PENDING offer past its deadline reads as EXPIRED.
export const TRADE={
 PENDING:{accept:'ACCEPTED',reject:'REJECTED',cancel:'CANCELLED'},
 ACCEPTED:{},REJECTED:{},CANCELLED:{},EXPIRED:{}
};
export const REPORT={OPEN:{resolve:'RESOLVED'},RESOLVED:{}};
export const SEASON={
 NONE:{create:'REGULAR'},
 REGULAR:{importRegular:'REGULAR',activateStats:'REGULAR',seed2:'PLAYOFFS_FINAL',seed4:'PLAYOFFS_SEMIS',archive:'ARCHIVED'},
 PLAYOFFS_SEMIS:{importPlayoff:'PLAYOFFS_SEMIS',advance:'PLAYOFFS_FINAL'},
 PLAYOFFS_FINAL:{importPlayoff:'PLAYOFFS_FINAL',archive:'ARCHIVED'},
 ARCHIVED:{rollover:'ROLLED_OVER'},
 ROLLED_OVER:{}
};
export const MFA={
 DISABLED:{start:'PENDING'},
 PENDING:{start:'PENDING',enable:'ENABLED'},
 ENABLED:{disable:'DISABLED'}
};

const conflict=(message,code)=>Object.assign(new Error(message),{status:409,...(code?{code}:{})});

/** Target status for `event` from `from`, or a 409 error naming both. */
export function next(machine,from,event,message,code){
 const to=machine[from]?.[event];
 if(!to)throw conflict(message||`Cannot ${event} from ${String(from||'unknown').toLowerCase()}`,code);
 return to;
}
export const can=(machine,from,event)=>!!machine[from]?.[event];

/** Stored draft status plus the time-derived phase the UI and API act on. */
export function draftPhase(d,now=Date.now()){
 if(!d)return 'NONE';
 if(d.status==='STALLED'||(d.status==='ACTIVE'&&d.stalled===true))return 'STALLED';
 if(d.status==='ACTIVE'&&Number.isFinite(d.deadline)&&d.deadline<=now)return 'AWAITING_AUTOPICK';
 return d.status;
}
/** Derived season phase from persisted season, playoff final, and rollover records. */
export function seasonPhase(season,{hasFinal=false,rolledOver=false}={}){
 if(!season)return 'NONE';
 if(season.archived)return rolledOver?'ROLLED_OVER':'ARCHIVED';
 if(season.playoffs===4)return hasFinal?'PLAYOFFS_FINAL':'PLAYOFFS_SEMIS';
 if(season.playoffs===2)return 'PLAYOFFS_FINAL';
 return 'REGULAR';
}
/** Derived MFA enrollment state from the persisted `mfa` row. */
export function mfaState(row){
 if(!row)return 'DISABLED';
 return row.enabled?'ENABLED':'PENDING';
}
/** Snake-order team on the clock, or null once every pick is made. */
export function onClock(d){
 if(!d||d.picks.length>=d.rounds*d.teams.length)return null;
 const turn=d.picks.length,round=Math.floor(turn/d.teams.length),seat=turn%d.teams.length;
 return d.teams[round%2?d.teams.length-1-seat:seat];
}
export function tradeStatus(t,now=Date.now()){return t.status==='PENDING'&&t.expires<=now?'EXPIRED':t.status}
