//! Sample player controls. The sheet and toolbar share the shell's filters.
use crate::{dom::*,shell,state::{PlayerFilters,SortKey}};
use playbook_core::sample::SAMPLE_PLAYERS;
use web_sys::Element;
fn count(f:&PlayerFilters)->usize{
 [f.position!="ALL",f.availability!="all",f.health!="all",f.nfl_team!="ALL",!f.min_points.is_empty()||!f.max_points.is_empty()].into_iter().filter(|v|*v).count()
}
pub fn toolbar(f:&PlayerFilters,n:usize)->(String,String,String){
 let quick=format!(r#"<div class="pb-quick" role="group" aria-label="Quick filters"><button type="button" class="pb-chip" data-pb-quick="available" aria-pressed="{}">Available only</button><button type="button" class="pb-chip" data-pb-quick="watch" aria-pressed="{}">Watchlist</button></div>"#,f.availability=="available",f.availability=="watch");
 let meta=format!(r#"<span class="pb-search-meta" aria-hidden="true">{n} player{} ? Week {} ? PPR</span>{}"#,plural(n),shell::week(),pick(media("(hover:hover) and (pointer:fine)"),r#"<kbd class="pb-kbd" aria-hidden="true">/</kbd>"#,""));
 let c=count(f);
 let (active,badge)=if c>0{(format!(" ({c} active)"),format!(r#"<span class="op-count">{c}</span>"#))}else{Default::default()};
 let toggle=format!(r#"<button type="button" class="op-filter-toggle" aria-haspopup="dialog" aria-label="Filters{active}"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>{badge}</button>"#);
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
 format!(r#"<div class="pb-hist" data-top="{top}" aria-hidden="true">{bars}</div><div class="pb-range"><input type="range" min="0" max="{top}" step="0.5" value="{lo}" data-range="min" aria-label="Minimum projected PPR"><input type="range" min="0" max="{top}" step="0.5" value="{hi}" data-range="max" aria-label="Maximum projected PPR"></div><p class="pb-fs-note">{} players with a projected value ? {} without one are hidden by a point range</p>"#,values.len(),SAMPLE_PLAYERS.len()-values.len())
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
 format!(r#"<section><h3>{title}</h3><div class="{}" role="group" aria-label="{title}">{buttons}</div></section>"#,pick(title=="Availability","pb-tiles","pb-seg"))
 };
 let positions=group("Position",&[("ALL","All"),("QB","QB"),("RB","RB"),("WR","WR"),("TE","TE"),("FLEX","FLEX")],&f.position);
 let availability=group("Availability",&[("all","All players"),("available","Available"),("roster","My roster"),("watch","Watchlist")],&f.availability);
 let health=group("Status",&[("all","Any status"),("healthy","No designation"),("questionable","Questionable")],&f.health);
 let sort=group("Sort by",&[("projection","Projection"),("delta","Difference"),("name","Name")],match f.sort{SortKey::Projection=>"projection",SortKey::Delta=>"delta",SortKey::Name=>"name"});
 let teams=by_id("nfl-team").map(|e|e.inner_html()).unwrap_or_default();
 body.set_inner_html(&format!(r#"{positions}{availability}<section><h3>Projected PPR <small>Playbook sample forecasts</small></h3>{}<div class="pb-minmax"><label>Minimum<input type="number" inputmode="decimal" min="0" max="200" step="0.1" data-mm="min-points" value="{}" placeholder="No minimum"></label><span aria-hidden="true">?</span><label>Maximum<input type="number" inputmode="decimal" min="0" max="200" step="0.1" data-mm="max-points" value="{}" placeholder="No maximum"></label></div></section>{health}<section><h3>NFL team</h3><label class="pb-select"><span class="sr-only">NFL team</span><select data-team>{teams}</select></label></section>{sort}"#,histogram(&f),esc(&f.min_points),esc(&f.max_points)));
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
pub fn start(){
 attr(&root(),"data-filter-sheet","on");
 on_document("playbook:open-filters",|_|open());
 on_document_capture("close",|e|if let Some(t)=target_element(&e).filter(|t|has_class(t,"pb-filter-sheet")){t.remove();if let Some(el)=q(".op-filter-toggle"){focus(&el)}});
 on_document("click",|e|{
 let Some(t)=target_element(&e) else{return};
 if within(&t,".op-filter-toggle"){open();return}
 if let Some(b)=closest(&t,"[data-pb-quick]"){
 let key=data(&b,"pb-quick");
 let app=shell::app();
 {let f=&mut app.borrow_mut().player_filters;f.availability=if f.availability==key{"all".into()}else{key.clone()};}
 shell::render();
 if let Some(el)=q(&format!(r#"[data-pb-quick="{key}"]"#)){focus(&el)}
 return
 }
 let Some(d)=closest(&t,".pb-filter-sheet") else{return};
 if within(&t,"[data-fs-close],[data-fs-show]")||t==d{close_dialog(&d);return}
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
 for name in ["input","change"]{on_document(name,move |e|{
 let Some(t)=target_element(&e) else{return};let Some(d)=closest(&t,".pb-filter-sheet") else{return};
 let app=shell::app();
 {let f=&mut app.borrow_mut().player_filters;let v=value_of(&t);
 if t.has_attribute("data-team"){f.nfl_team=v}
 else if t.has_attribute("data-mm"){if data(&t,"mm")=="min-points"{f.min_points=v}else{f.max_points=v}}
 else if t.has_attribute("data-range")&&name=="change"{
 let top=t.get_attribute("max").and_then(|s|s.parse().ok()).unwrap_or(200.);
 let point=v.parse::<f64>().unwrap_or(0.);
 if data(&t,"range")=="min"{let lo=point.min(f.max_points.parse().unwrap_or(top));f.min_points=if lo<=0.{String::new()}else{lo.to_string()}}
 else{let hi=point.max(f.min_points.parse().unwrap_or(0.));f.max_points=if hi>=top{String::new()}else{hi.to_string()}}
 }else{return}}
 shell::render();draw(&d,name=="input");
 });}
}
