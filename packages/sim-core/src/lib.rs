#![forbid(unsafe_code)]

use wasm_bindgen::prelude::*;

pub mod constants;
pub use world_format;
pub mod terrain;
pub mod world;

use terrain::TerrainChunk;
use terrain::{TerrainEditArea, TerrainEditOperation};
use world::{ChunkWorld, FlatSource, WorldBounds};

#[wasm_bindgen]
pub struct FlatWorld {
    world: ChunkWorld<FlatSource>,
}

#[wasm_bindgen]
impl FlatWorld {
    #[wasm_bindgen(constructor)]
    pub fn new(min_x: i32, min_z: i32, max_x: i32, max_z: i32) -> Result<FlatWorld, JsValue> {
        let bounds = WorldBounds {
            min_x,
            min_z,
            max_x,
            max_z,
        };
        let source = FlatSource::new().map_err(|error| JsValue::from_str(&error.to_string()))?;
        let world = ChunkWorld::new(bounds, source)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        Ok(Self { world })
    }

    #[wasm_bindgen(js_name = getChunk)]
    pub fn get_chunk(&mut self, cx: i32, cz: i32) -> Result<Vec<u8>, JsValue> {
        self.world
            .get(cx, cz)
            .map(|data| data.to_vec())
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = putChunk)]
    pub fn put_chunk(&mut self, cx: i32, cz: i32, data: Vec<u8>) -> Result<(), JsValue> {
        self.world
            .put(cx, cz, data)
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    #[wasm_bindgen(js_name = releaseChunk)]
    pub fn release_chunk(&mut self, cx: i32, cz: i32) {
        self.world.release(cx, cz);
    }
}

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

#[wasm_bindgen(js_name = decodeTerrainHeights)]
pub fn decode_terrain_heights(encoded: Vec<u8>) -> Result<Vec<i16>, JsValue> {
    let data = world_format::decode_chunk(&encoded)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let chunk = TerrainChunk::from_chunk_data(data)
        .map_err(|error| JsValue::from_str(&format!("{error:?}")))?;
    Ok(chunk.data().heights.to_vec())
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
