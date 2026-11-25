#![forbid(unsafe_code)]

use wasm_bindgen::prelude::*;

pub mod constants;
pub use world_format;

#[wasm_bindgen(start)]
pub fn initialize() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen(js_name = coreVersion)]
pub fn core_version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

#[wasm_bindgen(js_name = echoBuffer)]
pub fn echo_buffer(buffer: Vec<u8>) -> Vec<u8> {
    buffer
}

#[cfg(test)]
mod tests {
    use super::{core_version, echo_buffer};

    #[test]
    fn exports_package_version() {
        assert_eq!(core_version(), env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn echoes_transferred_buffer_contents() {
        assert_eq!(echo_buffer(vec![0, 1, 255]), vec![0, 1, 255]);
    }
}
