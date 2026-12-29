//! Sample player controls. The sheet and toolbar share the shell's filters.
use crate::{dom::*,hooks,shell,state::{PlayerFilters,SortKey},tables};
use playbook_core::sample::SAMPLE_PLAYERS;
use std::cell::RefCell;
use web_sys::Element;
fn count(f:&PlayerFilters)->usize{
 [f.position!="ALL",f.availability!="all",f.health!="all",f.nfl_team!="ALL",!f.min_points.is_empty()||!f.max_points.is_empty()].into_iter().filter(|v|*v).count()
}
pub fn toolbar(f:&PlayerFilters,n:usize)->(String,String,String){
 let quick=format!(r#"<div class="pb-quick" role="group" aria-label="Quick filters"><button type="button" class="pb-chip" data-pb-quick="available" aria-pressed="{}">Available only</button><button type="button" class="pb-chip" data-pb-quick="watch" aria-pressed="{}">Watchlist</button></div>"#,f.availability=="available",f.availability=="watch");
 let meta=format!(r#"<span class="pb-search-meta" aria-hidden="true">{n} player{} · Week {} · PPR</span>{}"#,plural(n),shell::week(),pick(media("(hover:hover) and (pointer:fine)"),r#"<kbd class="pb-kbd" aria-hidden="true">/</kbd>"#,""));
 let c=count(f);
 let (active,badge)=if c>0{(format!(" ({c} active)"),format!(r#"<span class="op-count">{c}</span>"#))}else{Default::default()};
 let toggle=format!(r#"<button type="button" class="op-filter-toggle" aria-haspopup="dialog" aria-expanded="false" aria-label="Filters{active}"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>{badge}</button>"#);
 (quick,meta,toggle)
}
fn histogram(f:&PlayerFilters)->String{
 let values:Vec<_>=SAMPLE_PLAYERS.iter().map(shell::projection).filter(|p|p.is_finite()).collect();
 if values.len()<2{return r#"<p class="pb-fs-note">Not enough projected values to chart.</p>"#.into()}
 let top=(values.iter().copied().fold(0.,f64::max)/5.).ceil().max(1.)*5.;
 let size=top/12.;
 let mut bins=[0;12];
 for v in &values{bins[((*v/size) as usize).min(11)]+=1;}
 let peak=*bins.iter().max().unwrap() as f64;
 let lo=f.min_points.parse::<f64>().unwrap_or(0.);
 let hi=f.max_points.parse::<f64>().unwrap_or(top);
 let bars:String=bins.into_iter().enumerate().map(|(i,c)|format!(r#"<i style="height:{}%" class="{}"></i>"#,if c==0{2.}else{(c as f64/peak*100.).max(8.)},pick((i+1) as f64*size>lo && (i as f64)*size<hi,"in",""))).collect();
 format!(r#"<div class="pb-hist" data-top="{top}" aria-hidden="true">{bars}</div><div class="pb-range"><input type="range" min="0" max="{top}" step="0.5" value="{lo}" data-range="min" aria-label="Minimum projected PPR"><input type="range" min="0" max="{top}" step="0.5" value="{}" data-range="max" aria-label="Maximum projected PPR"></div><p class="pb-fs-note">{} players with a projected value · {} without one are hidden by a point range</p>"#,hi.min(top),values.len(),SAMPLE_PLAYERS.len()-values.len())
}
fn draw(d:&Element,keep:bool){
 let f=shell::app().borrow().player_filters.clone();
 let n=shell::filtered().len();
 if let Some(btn)=find(d,"[data-fs-show]"){btn.set_inner_html(&format!(r#"<span>Show <span class="pb-num">{n}</span> player{}</span>"#,plural(n)));}
 if let Some(btn)=find(d,"[data-fs-clear]"){set_disabled(&btn,count(&f)==0);}
 if let Some(live)=find(d,".pb-fs-live"){sync_text(&live,&format!("{n} {}",pick(n==1,"player matches","players match")));}
 if keep{return}
 let Some(body)=find(d,".pb-fs-body") else{return};
 let y=body.scroll_top();
 let group=|title:&str,items:&[(&str,&str)],selected:&str|{
 let buttons:String=items.iter().map(|(v,l)|format!(r#"<button type="button" data-v="{v}" aria-pressed="{}">{l}</button>"#,*v==selected)).collect();
 let note=pick(title=="Status",r#"<p class="pb-fs-note">Designations in the sample pool are illustrative.</p>"#,"");
 let id=pick(title=="Position",r#" id="pb-fs-pos""#,"");
 format!(r#"<section><h3{id}>{title}</h3><div class="{}" role="group" aria-label="{title}">{buttons}</div>{note}</section>"#,pick(title=="Availability","pb-tiles","pb-seg"))
 };
 let positions=group("Position",&[("ALL","All"),("QB","QB"),("RB","RB"),("WR","WR"),("TE","TE"),("FLEX","FLEX")],&f.position);
 let availability=group("Availability",&[("all","All players"),("available","Available"),("roster","My roster"),("watch","Watchlist")],&f.availability);
 let health=group("Status",&[("all","Any status"),("healthy","No designation"),("questionable","Questionable")],&f.health);
 let sort=group("Sort by",&[("projection","Projection"),("delta","Difference"),("name","Name")],match f.sort{SortKey::Projection=>"projection",SortKey::Delta=>"delta",SortKey::Name=>"name"});
 let mut teams:Vec<_>=SAMPLE_PLAYERS.iter().map(|p|p.team).collect();teams.sort_unstable();teams.dedup();
 let teams:String=teams.iter().map(|t|format!("<option {}>{t}</option>",pick(*t==f.nfl_team,"selected",""))).collect();
 body.set_inner_html(&format!(r#"{positions}{availability}<section><h3>Projected PPR <small>Playbook sample forecasts</small></h3>{}<div class="pb-minmax"><label>Minimum<input type="number" inputmode="decimal" min="0" max="200" step="0.1" data-mm="min-points" value="{}" placeholder="No minimum"></label><span aria-hidden="true">–</span><label>Maximum<input type="number" inputmode="decimal" min="0" max="200" step="0.1" data-mm="max-points" value="{}" placeholder="No maximum"></label></div></section>{health}<section><h3>NFL team</h3><label class="pb-select"><span class="sr-only">NFL team</span><select data-team><option value="ALL">All teams</option>{teams}</select></label></section>{sort}"#,histogram(&f),esc(&f.min_points),esc(&f.max_points)));
 body.set_scroll_top(y);
}
fn open(){
 if by_id("nfl-team").is_none()||dialog_open(){return}
 let d=create("dialog","saved-dialog pb-filter-sheet");
 attr(&d,"aria-labelledby","pb-fs-title");
 d.set_inner_html(r#"<header class="pb-fs-head"><span></span><h2 id="pb-fs-title">Filters</h2><button type="button" class="icon-button" data-fs-close aria-label="Close filters"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></header><div class="pb-fs-body"></div><p class="pb-fs-live sr-only" role="status" aria-live="polite"></p><footer class="pb-fs-foot"><button type="button" class="pb-btn pb-btn-ghost" data-fs-clear>Clear all</button><button type="button" class="pb-btn pb-btn-primary" data-fs-show>Show players</button></footer>"#);
 if let Some(body)=doc().body(){let _=body.append_child(&d);}
 draw(&d,false);show_dialog(&d);
 if let Some(el)=find(&d,r#".pb-seg [aria-pressed="true"]"#){focus(&el)}
}
/// One active filter, shown as a removable chip above the table.
#[derive(Debug,Clone,Copy,PartialEq,Eq)]
enum Chip{Team,Health,Min,Max,Availability,Query,Column}
fn chips(f:&PlayerFilters,column:Option<String>)->Vec<(Chip,String)>{
 let health=match f.health.as_str(){"all"=>None,"healthy"=>Some("No sample designation"),_=>Some("Questionable · sample")};
 let availability=match f.availability.as_str(){"available"=>Some("Available"),"roster"=>Some("My roster"),"watch"=>Some("Watchlist"),_=>None};
 [
 (Chip::Team,(f.nfl_team!="ALL").then(||format!("Team · {}",f.nfl_team))),
 (Chip::Health,health.map(Into::into)),
 (Chip::Min,(!f.min_points.is_empty()).then(||format!("≥ {} PPR",f.min_points))),
 (Chip::Max,(!f.max_points.is_empty()).then(||format!("≤ {} PPR",f.max_points))),
 (Chip::Availability,availability.map(Into::into)),
 (Chip::Query,(!f.query.is_empty()).then(||format!("“{}”",f.query))),
 (Chip::Column,column),
 ].into_iter().filter_map(|(chip,label)|Some((chip,label?))).collect()
}
fn active_chips(panel:&Element)->Vec<(Chip,String)>{
 chips(&shell::app().borrow().player_filters,tables::column_filter(panel))
}
fn draw_chips(){
 let Some(panel)=by_id("player-search").and_then(|el|closest(&el,".table-panel")) else{return};
 let Some(toolbar)=find(&panel,".table-toolbar") else{return};
 if find(&panel,".op-chips").is_none(){before(&toolbar,"afterend",r#"<div class="op-chips" aria-label="Active filters" role="group"></div>"#);}
 let Some(host)=find(&panel,".op-chips") else{return};
 let active=active_chips(&panel);
 let mut markup:String=active.iter().enumerate().map(|(i,(_,label))|{let l=esc(label);format!(r#"<span class="op-chip">{l}<button type="button" data-chip="{i}" aria-label="Remove filter {l}">×</button></span>"#)}).collect();
 if active.len()>1{markup.push_str(r#"<button type="button" class="op-chip-clear" data-chip="all">Clear all</button>"#)}
 set_hidden(&host,active.is_empty());
 // Rewriting unchanged chips would drop keyboard focus.
 if host.get_attribute("data-shown").as_deref()!=Some(&markup){attr(&host,"data-shown",&markup);host.set_inner_html(&markup);}
}
fn remove_chip(button:&Element){
 let Some(panel)=closest(button,".table-panel") else{return};
 let mut active=active_chips(&panel);
 if let Ok(i)=data(button,"chip").parse::<usize>(){active=active.into_iter().skip(i).take(1).collect();}
 if active.iter().any(|c|c.0==Chip::Column){tables::clear_column_filter(&panel);}
 let app=shell::app();
 {let f=&mut app.borrow_mut().player_filters;let none=PlayerFilters::default();
 for (chip,_) in &active{match chip{
 Chip::Team=>f.nfl_team.clone_from(&none.nfl_team),
 Chip::Health=>f.health.clone_from(&none.health),
 Chip::Min=>f.min_points.clear(),
 Chip::Max=>f.max_points.clear(),
 Chip::Availability=>f.availability.clone_from(&none.availability),
 Chip::Query=>f.query.clear(),
 Chip::Column=>{}
 }}}
 if active.iter().any(|c|c.0!=Chip::Column){shell::render();}else{hooks::content_changed();}
 if let Some(el)=q(".op-filter-toggle"){focus(&el)}
}
thread_local!{static TYPING:RefCell<Option<Timer>>=const{RefCell::new(None)};}
/// Lights the bars inside the two handles while one is being dragged.
fn preview_range(d:&Element){
 let at=|which:&str|find(d,&format!(r#"[data-range="{which}"]"#)).and_then(|el|value_of(&el).parse::<f64>().ok()).unwrap_or(0.);
 let (a,b)=(at("min"),at("max"));let (lo,hi)=(a.min(b),a.max(b));
 let bars=find_all(d,".pb-hist i");
 let top=find(d,".pb-hist").and_then(|el|data(&el,"top").parse::<f64>().ok()).unwrap_or(0.);
 let size=top/bars.len().max(1) as f64;
 for (i,bar) in bars.iter().enumerate(){class(bar,"in",(i+1) as f64*size>lo&&(i as f64)*size<hi);}
}
pub fn start(){
 hooks::after_render(draw_chips);
 attr(&root(),"data-filter-sheet","on");
 on_document("playbook:open-filters",|_|open());
 on_document_capture("close",|e|if let Some(t)=target_element(&e).filter(|t|has_class(t,"pb-filter-sheet")){t.remove();if let Some(el)=q(".op-filter-toggle"){focus(&el)}});
 on_document("click",|e|{
 let Some(t)=target_element(&e) else{return};
 if within(&t,".op-filter-toggle"){open();return}
 if let Some(b)=closest(&t,"[data-chip]"){remove_chip(&b);return}
 if let Some(b)=closest(&t,"[data-pb-quick]"){
 let key=data(&b,"pb-quick");
 let app=shell::app();
 {let f=&mut app.borrow_mut().player_filters;f.availability=if f.availability==key{"all".into()}else{key.clone()};}
 shell::render();
 if let Some(el)=q(&format!(r#"[data-pb-quick="{key}"]"#)){focus(&el)}
 return
 }
 let Some(d)=closest(&t,".pb-filter-sheet") else{return};
 if within(&t,"[data-fs-close],[data-fs-show]"){close_dialog(&d);return}
 let app=shell::app();
 let mut selector=String::new();
 {let f=&mut app.borrow_mut().player_filters;
 if within(&t,"[data-fs-clear]"){f.reset()}
 else if let Some(btn)=closest(&t,"[data-v]"){
 let v=data(&btn,"v");let group=btn.parent_element().and_then(|el|el.get_attribute("aria-label")).unwrap_or_default();
 selector=format!(r#"[aria-label="{group}"] [data-v="{v}"]"#);
 match group.as_str(){"Position"=>f.position=v,"Availability"=>f.availability=v,"Status"=>f.health=v,"Sort by"=>{let key=match v.as_str(){"name"=>SortKey::Name,"delta"=>SortKey::Delta,_=>SortKey::Projection};if f.sort!=key{f.sort=key;f.sort_desc=key!=SortKey::Name;}},_=>return}
 }else{return}}
 shell::render();draw(&d,false);
 if !selector.is_empty(){if let Some(el)=find(&d,&selector){focus_quietly(&el)}}
 });
 on_document("input",|e|{
 let Some(t)=target_element(&e) else{return};let Some(d)=closest(&t,".pb-filter-sheet") else{return};
 if t.has_attribute("data-range"){preview_range(&d);return}
 if !t.has_attribute("data-mm"){return}
 TYPING.set(Timer::once(250.,move||{
 let (minimum,v)=(data(&t,"mm")=="min-points",value_of(&t));
 let app=shell::app();
 {let f=&mut app.borrow_mut().player_filters;if minimum{f.min_points=v}else{f.max_points=v}}
 shell::render();draw(&d,true);
 }));
 });
 on_document("change",|e|{
 let Some(t)=target_element(&e) else{return};let Some(d)=closest(&t,".pb-filter-sheet") else{return};
 let app=shell::app();
 let selector;
 {let f=&mut app.borrow_mut().player_filters;let v=value_of(&t);
 if t.has_attribute("data-team"){f.nfl_team=v;selector="[data-team]".to_string()}
 else if t.has_attribute("data-range"){
 let which=data(&t,"range");selector=format!(r#"[data-range="{which}"]"#);
 let top=t.get_attribute("max").and_then(|s|s.parse().ok()).unwrap_or(200.);
 let point=v.parse::<f64>().unwrap_or(0.);
 if which=="min"{let lo=point.min(f.max_points.parse().unwrap_or(top));f.min_points=if lo<=0.{String::new()}else{lo.to_string()}}
 else{let hi=point.max(f.min_points.parse().unwrap_or(0.));f.max_points=if hi>=top{String::new()}else{hi.to_string()}}
 }else{return}}
 shell::render();draw(&d,false);
 if let Some(el)=find(&d,&selector){focus_quietly(&el)}
 });
}
#[cfg(test)]
mod tests{
 use super::*;
 #[test]
 fn chips_name_every_active_filter_in_toolbar_order(){
 assert!(chips(&PlayerFilters::default(),None).is_empty());
 let f=PlayerFilters{nfl_team:"BUF".into(),health:"questionable".into(),min_points:"5".into(),max_points:"20".into(),availability:"watch".into(),query:"allen".into(),..PlayerFilters::default()};
 let labels:Vec<_>=chips(&f,Some("Any column · qb".into())).into_iter().map(|c|c.1).collect();
 assert_eq!(labels,["Team · BUF","Questionable · sample","≥ 5 PPR","≤ 20 PPR","Watchlist","“allen”","Any column · qb"]);
 }
}
