#![forbid(unsafe_code)]

pub mod constants;
pub mod generator;
pub mod normalizer;

#[cfg(target_arch = "wasm32")]
mod wasm;
