use wasm_bindgen::prelude::*;
use world_format::{encode_chunk, ChunkData, MapBounds};

use crate::generator::{preset_ids, preset_json, Generator};

#[wasm_bindgen]
pub struct MapGenerator {
    generator: Generator,
}

#[wasm_bindgen]
impl MapGenerator {
    /// Seed is a decimal string to preserve all 64 bits in JavaScript.
    #[wasm_bindgen(constructor)]
    pub fn new(
        seed: &str,
        preset: &str,
        min_x: i32,
        min_z: i32,
        max_x: i32,
        max_z: i32,
        sea_level_steps: i32,
    ) -> Result<Self, JsValue> {
        let seed = seed
            .parse::<u64>()
            .map_err(|error| JsValue::from_str(&format!("invalid seed: {error}")))?;
        let sea_level_steps = i16::try_from(sea_level_steps)
            .map_err(|_| JsValue::from_str("sea level must fit int16"))?;
        let bounds = MapBounds {
            min_x,
            min_z,
            max_x,
            max_z,
        };
        let generator = Generator::new_with_fog_ring(seed, bounds, preset, sea_level_steps)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        Ok(Self { generator })
    }

    /// Returns a world-format v1 encoded chunk.
    #[wasm_bindgen(js_name = generateChunk)]
    pub fn generate_chunk(&self, cx: i32, cz: i32) -> Result<Vec<u8>, JsValue> {
        let chunk = self
            .generator
            .generate_chunk(cx, cz)
            .map_err(|error| JsValue::from_str(&error.to_string()))?;
        encode_chunk(&ChunkData::from(&chunk))
            .map_err(|error| JsValue::from_str(&error.to_string()))
    }

    /// Toggles the finite-map erosion pass without changing the world-format contract.
    #[wasm_bindgen(js_name = setErosionEnabled)]
    pub fn set_erosion_enabled(&mut self, enabled: bool) {
        self.generator.set_erosion_enabled(enabled);
    }
}

#[wasm_bindgen(js_name = mapPresetIds)]
pub fn map_preset_ids() -> String {
    preset_ids().collect::<Vec<_>>().join(",")
}

#[wasm_bindgen(js_name = mapPresetJson)]
pub fn map_preset_json(id: &str) -> Result<String, JsValue> {
    preset_json(id)
        .map(str::to_owned)
        .ok_or_else(|| JsValue::from_str(&format!("unknown map preset: {id}")))
}
