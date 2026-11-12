// NFL game days follow Eastern time; carry a late game across midnight until final.
export function gameDayIsOpen(events,now=Date.now()){
 const day=t=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));
 const current=day(now),ongoing=events.filter(e=>e.status?.type?.state==='in'),days=new Set([current,...ongoing.map(e=>day(e.date))]);
 return [...days].some(date=>{const games=events.filter(e=>day(e.date)===date&&!['STATUS_POSTPONED','STATUS_CANCELED','STATUS_CANCELLED'].includes(e.status?.type?.name));return games.length>0&&games.some(e=>Date.parse(e.date)<=now)&&games.some(e=>!e.status?.type?.completed)});
}
