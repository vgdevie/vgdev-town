//! Terrain and hydrology map generation and normalization, with a WASM interface.
#![forbid(unsafe_code)]

pub mod constants;
pub mod generator;
mod hydrology;
mod mountains;
pub mod normalizer;
mod relief;

#[cfg(target_arch = "wasm32")]
mod wasm;
