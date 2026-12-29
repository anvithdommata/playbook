use crate::{dom::*,shell::{self,Route}};
use playbook_core::sample::{SAMPLE_PLAYERS,match_score,team_season};
use std::cell::RefCell;
use web_sys::Element;
#[derive(Clone,Copy)]
enum Action{Page(Route),Player(&'static str,&'static str),Team(usize)}
enum Palette{Closed,Open{opener:Option<Element>,cursor:usize,results:Vec<Action>}}
thread_local!{static PALETTE:RefCell<Palette>=const{RefCell::new(Palette::Closed)};}
fn close(restore:bool){
 let old=PALETTE.replace(Palette::Closed);
 if let Some(d)=q(".command-palette"){close_dialog(&d);d.remove();}
 if let Palette::Open{opener:Some(el),..}=old{if restore{focus(&el)}}
}
fn toggle(){
 if q(".command-palette").is_some(){close(true);return}
 let d=create("dialog","command-palette");
 attr(&d,"aria-label","Search Playbook");
 d.set_inner_html(r#"<div class="command-input"><span>⌕</span><input aria-label="Search pages, players and teams" placeholder="Jump to a player, a page, or a team…" autocomplete="off" role="combobox" aria-expanded="true" aria-controls="command-results" aria-autocomplete="list"><button aria-label="Close search">esc</button></div><div id="command-results" role="listbox"></div><div class="command-footer">↑ ↓ Navigate · Enter Open · Esc Close</div>"#);
 PALETTE.set(Palette::Open{opener:active_element(),cursor:0,results:vec![]});
 if let Some(body)=doc().body(){let _=body.append_child(&d);}
 show_dialog(&d);draw(0);
 if let Some(el)=find(&d,"input"){focus(&el)}
}
fn draw(delta:i32){
 let Some(input)=q(".command-palette input") else{return};
 let query=value_of(&input);
 let mut rows=Vec::new();
 let mut add=|label:&str,group:&str,hint:&str,action| {
 let score=match_score(&query,label).min(match_score(&query,hint));
 if score.is_finite(){rows.push((score,esc(label),group.to_owned(),esc(hint),action));}
 };
 use Route::*;
 for page in [Team,Matchup,Players,Transactions,Standings,Draft,Commish,Lab,Account,Leagues,Home,Overview]{
 add(page.title(),"Pages","Open page",Action::Page(page));
 }
 for p in SAMPLE_PLAYERS{add(p.name,"Players",&format!("{} · {}",p.team,p.pos),Action::Player(p.id,p.name));}
 if shell::is_sample(){for t in team_season(&shell::league()).teams{add(&t.name,"Teams",&format!("{}–{}",t.wins,t.losses),Action::Team(t.id))}}
 rows.sort_by(|a,b|a.0.total_cmp(&b.0));rows.truncate(40);
 let cursor=PALETTE.with_borrow_mut(|p|{
 let Palette::Open{cursor,results,..}=p else{return 0};
 *results=rows.iter().map(|r|r.4).collect();
 *cursor=if delta==0{0}else{(*cursor as i32+delta).rem_euclid(rows.len().max(1) as i32) as usize};*cursor
 });
 let mut markup=String::new();
 for (i,(_,label,group,hint,_)) in rows.iter().enumerate(){
 let selected=i==cursor;
 markup+=&format!(r#"<button role="option" id="command-{i}" aria-selected="{selected}" data-command="{i}" class="{}"><span><small>{group}</small>{label}</span><span>{hint} {}</span></button>"#,pick(selected,"selected",""),pick(selected,"↵",""));
 }
 if rows.is_empty(){markup.push_str(r#"<p class="command-empty">No matches. Try a player name, team or page.</p>"#);attr(&input,"aria-activedescendant","")}else{attr(&input,"aria-activedescendant",&format!("command-{cursor}"))}
 if let Some(el)=by_id("command-results"){el.set_inner_html(&markup);}
 if let Some(el)=q("#command-results .selected"){js_call(&el,"scrollIntoView",&js_sys::Array::of1(&js_sys::JSON::parse(r#"{"block":"nearest"}"#).unwrap()));}
}
fn activate(i:Option<usize>){
 let action=PALETTE.with_borrow(|p|match p{Palette::Open{results,cursor,..}=>results.get(i.unwrap_or(*cursor)).copied(),_=>None});
 let Some(action)=action else{return};close(false);
 match action{
 Action::Page(page)=>shell::navigate(page),
 Action::Player(id,_) if shell::is_sample()=>crate::player_card::open_player_card(id),
 Action::Player(_,name)=>{shell::navigate(Route::Players);crate::api::dispatch_custom_event("playbook:search-player",&serde_json::json!(name));},
 Action::Team(id)=>{
 let s=team_season(&shell::league());let Some(t)=s.teams.get(id) else{return};
 let mut rows=String::new();
 for w in &s.weeks{
 if let Some(g)=w.games.iter().find(|g|g.a==id||g.b==id){
 let (opp,own,other)=if g.a==id{(g.b,g.home,g.away)}else{(g.a,g.away,g.home)};
 let (score,result)=match (own,other){(Some(a),Some(b))=>(format!("{a:.1} – {b:.1}"),if a>b{"W"}else if a<b{"L"}else{"T"}),_=>("Not supplied".into(),"?")};
 rows+=&format!("<tr><td>{}</td><td>{}</td><td>{score}</td><td>{result}</td></tr>",w.week,esc(&s.teams[opp].name));
 }}
 shell::show_modal(&esc(&t.name),&format!("<p>Simulated season · {}–{} · {:.1} PF · {:.1} PA · {budget} FAAB</p><table><thead><tr><th>Week</th><th>Opponent</th><th>Score</th><th>Result</th></tr></thead><tbody>{rows}</tbody></table>",t.wins,t.losses,t.pf,t.pa,budget=t.faab));
 }
 }
}
pub fn start(){
 on_document("playbook:search",|_|toggle());
 on_document("input",|e|if target_element(&e).is_some_and(|t|within(&t,".command-palette input")){draw(0)});
 on_document("click",|e|{
 let Some(t)=target_element(&e) else{return};
 if within(&t,"#global-search"){toggle()}
 else if within(&t,".command-input button")||has_class(&t,"command-palette"){close(true)}
 else if let Some(el)=closest(&t,"[data-command]"){activate(data(&el,"command").parse().ok());}
 });
 on_document_capture("cancel",|e|if target_element(&e).is_some_and(|t|has_class(&t,"command-palette")){e.prevent_default();close(true)});
 on_document_capture("keydown",|e|{
 let Some(t)=target_element(&e) else{return};let key=key_of(&e);
 if within(&t,".command-palette"){
 match key.as_str(){"ArrowUp"=>draw(-1),"ArrowDown"=>draw(1),"Enter"=>activate(None),"Escape"=>close(true),_=>return}
 e.prevent_default();e.stop_propagation();
 }else if key=="/"&&!["ctrlKey","metaKey","altKey"].iter().any(|k|js_get(&e,k).is_truthy())&&!within(&t,"input,textarea,select,[contenteditable]")&&!dialog_open(){
 if let Some(input)=q("#player-search,#saved-player-search").filter(|el|html(el).offset_parent().is_some()){e.prevent_default();focus(&input);js_call(&input,"select",&js_sys::Array::new());}
 }
 });
}
