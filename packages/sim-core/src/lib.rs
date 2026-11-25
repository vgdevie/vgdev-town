#![forbid(unsafe_code)]

use wasm_bindgen::prelude::*;

pub mod constants;
pub use world_format;
pub mod terrain;

use terrain::TerrainChunk;
use terrain::{TerrainEditArea, TerrainEditOperation};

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

#[wasm_bindgen(js_name = createFlatChunk)]
pub fn create_flat_chunk() -> Vec<u8> {
    TerrainChunk::default()
        .encoded()
        .expect("a default chunk must always be encodable")
}

#[wasm_bindgen(js_name = editChunk)]
#[allow(clippy::too_many_arguments)]
pub fn edit_chunk(
    encoded: Vec<u8>,
    operation: u8,
    min_x: usize,
    min_z: usize,
    max_x: usize,
    max_z: usize,
    amount: i16,
    sharp: bool,
    target_height: i16,
) -> Result<Vec<u8>, JsValue> {
    let data = world_format::decode_chunk(&encoded)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let operation = match operation {
        0 => TerrainEditOperation::Raise,
        1 => TerrainEditOperation::Lower,
        2 => TerrainEditOperation::Flatten,
        3 => TerrainEditOperation::Smooth,
        _ => return Err(JsValue::from_str("unsupported terrain operation")),
    };
    let mut chunk = TerrainChunk::from_chunk_data(data)
        .map_err(|error| JsValue::from_str(&format!("{error:?}")))?;
    let area = TerrainEditArea {
        min_x,
        min_z,
        max_x,
        max_z,
    };
    chunk
        .edit(operation, area, amount, sharp, target_height)
        .map_err(|error| JsValue::from_str(&format!("{error:?}")))?;
    chunk
        .encoded()
        .map_err(|error| JsValue::from_str(&error.to_string()))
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
