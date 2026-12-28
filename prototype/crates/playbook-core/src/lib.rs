//! Playbook shared pure-Rust domain crate.
//! Compiles identically for native server binaries and `wasm32-unknown-unknown` browser bundles.

pub mod assistant;
pub mod charts;
pub mod js;
pub mod league;
pub mod live;
pub mod sample;
pub mod scoring;
pub mod state_machines;

pub use state_machines::*;
