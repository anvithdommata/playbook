pub mod api;
pub mod charts_dom;
pub mod dialogs;
pub mod dom;
pub mod hooks;
pub mod particles;
pub mod player_card;
pub mod prefs;
pub mod profile_menu;
pub mod sample;
pub mod sample_layout;
pub mod sample_live;
pub mod sheet;
pub mod shell;
mod search;
mod filters;
pub mod state;
pub mod ui_kit;
pub mod saved;


pub mod assistant;

use dom::{on_document, on_window, motion_off};

#[wasm_bindgen::prelude::wasm_bindgen(start)]
pub fn start() {
    std::panic::set_hook(Box::new(|info| web_sys::console::error_1(&info.to_string().into())));
    prefs::start();
    hooks::start();
    shell::start();
    search::start();
    filters::start();
    sample::start();
    saved::start(&shell::app());
    profile_menu::start();
    ui_kit::start();
    on_document("gridiron:render", |_| {
        if let Some(root) = dom::by_id("platform-page").filter(|_| shell::route().in_sample()) {
            sample::mount(&root);
        }
        if shell::route() == shell::Route::Home {
            particles::mount_how_it_works_steps(motion_off());
        }
    });
    on_window("resize", |_| hooks::content_changed());
    shell::render();
}
