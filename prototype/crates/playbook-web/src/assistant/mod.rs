//! The assistant keeps conversations in memory for this login only.
mod account;
mod cards;
mod providers;
mod switcher;

use std::cell::{Cell,RefCell};
use serde_json::{json,Value};
use wasm_bindgen_futures::spawn_local;
use web_sys::Element;
use crate::api::{api_get,api_post,by_id,query_selector};
use crate::saved::util::*;
use crate::state::{AssistantRequestState as Request, OverlayState, SharedState};
use switcher::DRAWER;

enum Message {
    Question(String),
    Reply(Value,String),
    Error(String,String),
    Connect{local:bool,choose:bool},
}

thread_local!{
    static HISTORY:RefCell<Vec<Message>>=const{RefCell::new(Vec::new())};
    static RETURN:RefCell<Option<Element>>=const{RefCell::new(None)};
    static ASK:Cell<u64>=const{Cell::new(0)};
    static LOAD:Cell<u64>=const{Cell::new(0)};
}

fn showing()->bool {by_id("assistant-form").is_some()}
fn value(id:&str)->String{by_id(id).as_ref().map(value_of).unwrap_or_default()}
fn reload(known:Option<bool>){
    let ticket=LOAD.get()+1;
    LOAD.set(ticket);
    spawn_local(async move {
        if !providers::load(&DRAWER,known).await || ticket!=LOAD.get() || !showing(){return}
        let Ok(rows)=api_get("/leagues").await else{return};
        if ticket!=LOAD.get(){return}
        if let Some(select)=by_id("assistant-league"){
            let current=value_of(&select);
            let options=each(rows.list(),|l|format!(r#"<option value="{}" {}>{}</option>"#,l.e("id"),when(current==l.s("id"),"selected"),l.e("name")));
            select.set_inner_html(&format!(r#"<option value="">No connected league</option>{options}"#));
        }
    });
}

pub fn open_assistant_drawer(state:&SharedState,question:Option<&str>){
    if !showing(){
        let Some(root)=by_id("drawer-root") else{return};
        crate::shell::close_modal(false);
        RETURN.set(active_element());
        state.borrow_mut().overlay=OverlayState::DrawerAssistant{return_focus:None};
        let league=query_selector("#saved-fantasy-page, #league-workspace").map(|el|data(&el,"league")).unwrap_or_default();
        let league_option=when(!league.is_empty(),format!(r#"<option value="{}" selected>Selected saved league</option>"#,esc(&league)));
        let week=value_at("#saved-week, #native-week").and_then(|s|s.parse::<u8>().ok()).unwrap_or_else(||state.borrow().workspace.active_week());
        let suggestions=each(&["jefferson or wilson this week?","Who should I start at flex?","Which NFL players are trending?","Bid $5 on the best available RB"],|q|format!(r#"<button class="suggestion" data-prompt="{q}">{q} ↗</button>"#));
        root.set_inner_html(&format!(include_str!("drawer.html"),league_option=league_option,week=week,suggestions=suggestions));
        emit("gridiron:overlay");
        redraw();
        switcher::draw();
        reload(None);
    }
    if let Some(question)=question {ask(state,question.to_string());}
    if let Some(input)=by_id("assistant-question"){focus(&input);}
}

pub fn close_assistant_drawer(state:&SharedState){
    LOAD.set(LOAD.get()+1);
    state.borrow_mut().overlay=OverlayState::None;
    state.borrow_mut().assistant_request=Request::Idle;
    if let Some(root)=by_id("drawer-root"){root.set_inner_html("");}
    if let Some(el)=RETURN.take().filter(|e|e.is_connected()){focus(&el);}
}

fn render_message(m:&Message)->String {
    match m {
        Message::Question(q)=>format!(r#"<div class="chat-message user">{}</div>"#,esc(q)),
        Message::Reply(result,meta)=>{
            let chart=if result.at("charts").list().is_empty(){result.at("chart")}else{result.at("charts")};
            format!(r#"<div class="chat-message ">{}{}{}{}<small class="assistant-meta">{}</small></div>"#,cards::decision(result.at("decision")),result.e("answer"),cards::chart(chart),cards::actions(result.at("actions")),esc(meta))
        },
        Message::Error(msg,q)=>format!(r#"<div class="chat-message ">{}<br><button class="button small" data-prompt="{}">Retry question</button></div>"#,esc(msg),esc(q)),
        Message::Connect{local,choose}=>{
            let title=if *choose{"Choose a provider"}else{"Connect your AI"};
            let hint=if *choose{"Select a CLI above, then send your question again."}else if *local{providers::CONNECT_LOCAL}else{providers::CONNECT_HOSTED};
            let actions=when(*local,r##"<div class="asw-connect-actions"><a class="button small" href="#account" data-nav="account">Open Account</a><button type="button" class="button small" data-asw-refresh>Re-check CLIs</button></div>"##);
            format!(r#"<div class="chat-message is-connect" data-assistant-connect-notice><strong>{title}</strong><p>{hint}</p><p class="assistant-meta">Free local answers (comparisons, trending, lineup checks) still work from the box below.</p>{actions}</div>"#)
        }
    }
}

fn redraw(){
    let Some(el)=by_id("messages") else{return};
    let busy=crate::shell::app().borrow().assistant_request!=Request::Idle;
    let mut html=HISTORY.with_borrow(|messages|each(messages,render_message));
    if busy{html.push_str(r#"<p role="status" class="assistant-waiting"><span class="pb-shimmer-text">Thinking… (up to 45 seconds)</span></p>"#);}
    el.set_inner_html(&html);
    if let Some(button)=query_selector("#assistant-form button"){set_disabled(&button,busy);}
    if html.contains("data-bklit-chart"){emit("gridiron:platform-mounted");}
    if let Some(body)=closest(&el,".drawer-body").filter(|_|!html.is_empty()){body.set_scroll_top(body.scroll_height());}
}

fn ask(state:&SharedState,q:String){
    if q.is_empty()||state.borrow().assistant_request!=Request::Idle{return}
    let ask_seq=ASK.get()+1;
    ASK.set(ask_seq);
    let ticket=Request::Waiting{ask_seq};
    state.borrow_mut().assistant_request=ticket;
    let names=|id|value(id).split(',').map(str::trim).filter(|s|!s.is_empty()).map(String::from).collect::<Vec<_>>();
    let week=value("assistant-week").parse::<u8>().unwrap_or_else(|_|state.borrow().workspace.active_week());
    let mut body=json!({"question":q,"week":week,"task":value("assistant-task"),"source":value("assistant-source"),"tradeGive":names("assistant-trade-give"),"tradeReceive":names("assistant-trade-receive")});
    let league=value("assistant-league");
    if !league.is_empty(){body["leagueId"]=json!(league);}
    let active=DRAWER.with_borrow(|p|p.data.at("active").clone());
    HISTORY.with_borrow_mut(|h|h.push(Message::Question(q.clone())));
    redraw();
    let state=state.clone();
    spawn_local(async move{
        if state.borrow().assistant_request!=ticket{return}
        let reply=api_post("/assistant",&body).await;
        if state.borrow().assistant_request!=ticket{return}
        state.borrow_mut().assistant_request=Request::Idle;
        let message=match reply{
            Ok(result)=>{let meta=cards::meta(&result,&active);Message::Reply(result,meta)}
            Err(e) if e.code=="NO_AI_CONNECTED"=>{
                if let Some(input)=by_id("assistant-question").filter(|i|value_of(i).is_empty()){set_value(&input,&q);}
                let data=DRAWER.with_borrow(|p|p.data.clone());
                if data.yes() && data.s("active.mode")!="none"{reload(None);}
                Message::Connect{local:data.has("localCliEnabled"),choose:data.s("active.mode")=="none" && providers::any_usable(&data)}
            }
            Err(e)=>Message::Error(e.message,q)
        };
        HISTORY.with_borrow_mut(|h|h.push(message));
        redraw();
        if let Some(input)=by_id("assistant-question"){focus(&input);}
    });
}

pub fn start(state:&SharedState){
    on_document("gridiron:platform-mounted",|_|account::mount());
    on_document("playbook:assistant-provider-change",|e|{
        let d=event_detail(&e);
        providers::sync(&account::ACCOUNT,&d);
        providers::sync(&DRAWER,&d);
    });
    let s=state.clone();
    on_document("playbook:auth-change",move|e|{
        providers::auth_changed();
        LOAD.set(LOAD.get()+1);
        HISTORY.take();
        cards::clear();
        account::reset();
        s.borrow_mut().assistant_request=Request::Idle;
        redraw();
        if let Some(el)=by_id("assistant-league"){el.set_inner_html(r#"<option value="">No connected league</option>"#);}
        for id in ["assistant-question","assistant-trade-give","assistant-trade-receive"]{if let Some(el)=by_id(id){set_value(&el,"");}}
        let d=event_detail(&e);
        let known=d.at("session").is_object().then(||d.has("session.user"));
        providers::reset(&DRAWER,known,showing,reload);
        providers::reset(&account::ACCOUNT,known,account::showing,account::reload);
    });
    on_document("change",|e|{
        let Some(t)=target_element(&e) else{return};
        account::on_change(&t);
        switcher::on_change(&t);
        if t.id()=="assistant-task"{if let Some(fields)=by_id("assistant-trade-fields"){set_hidden(&fields,value_of(&t)!="trade_calculator");}}
    });
    let s=state.clone();
    on_document("click",move|e|{
        let Some(t)=target_element(&e) else{return};
        account::on_click(&t);
        if closest(&t,"[data-league]").is_some(){HISTORY.take();cards::clear();}
        if closest(&t,".drawer").is_none(){return}
        cards::on_click(&t,redraw);
        if closest(&t,"[data-asw-refresh]").is_some(){switcher::refresh();}
        if let Some(b)=closest(&t,"[data-prompt]"){
            if let Some(task)=by_id("assistant-task"){set_value(&task,"auto");}
            if let Some(fields)=by_id("assistant-trade-fields"){set_hidden(&fields,true);}
            open_assistant_drawer(&s,Some(&data(&b,"prompt")));
        }
    });
    let s=state.clone();
    on_document("submit",move|e|{
        if target_element(&e).is_some_and(|el|el.id()=="assistant-form"){
            e.prevent_default();
            if s.borrow().assistant_request!=Request::Idle{return}
            if let Some(input)=by_id("assistant-question"){
                let q=value_of(&input).trim().to_string();
                set_value(&input,"");
                ask(&s,q);
            }
        }
    });
}
