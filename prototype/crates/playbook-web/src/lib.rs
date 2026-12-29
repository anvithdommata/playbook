pub mod api;
pub mod dialogs;
pub mod dom;
pub mod hooks;
pub mod player_card;
pub mod prefs;
pub mod profile_menu;
mod reveal;
pub mod sample;
pub mod sample_layout;
pub mod sample_live;
pub mod sheet;
pub mod shell;
mod search;
mod filters;
pub mod state;
mod tables;
mod trending;
pub mod ui_kit;
pub mod saved;


pub mod assistant;

use dom::{on_document, on_window};

#[wasm_bindgen::prelude::wasm_bindgen(start)]
pub fn start() {
    std::panic::set_hook(Box::new(|info| web_sys::console::error_1(&info.to_string().into())));
    prefs::start();
    hooks::start();
    shell::start();
    search::start();
    tables::start();
    filters::start();
    trending::start();
    reveal::start();
    player_card::start();
    sample::start();
    saved::start(&shell::app());
    profile_menu::start();
    ui_kit::start();
    on_document("gridiron:render", |_| {
        if let Some(root) = dom::by_id("platform-page").filter(|_| shell::route().in_sample()) {
            sample::mount(&root);
        }
    });
    on_window("resize", |_| hooks::content_changed());
    shell::render();
}
