//! Binary encoding, decoding and validation of manually placed props.
use crate::constants::{grid, world_format};
use crate::{valid_building_asset_id, FormatError};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManualProp {
    pub asset_id: String,
    pub x: u8,
    pub z: u8,
    pub cell_x: u8,
    pub cell_z: u8,
    pub rotation: u8,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ManualProps {
    V1(Vec<ManualProp>),
    Unknown(Vec<u8>),
}

pub fn decode_manual_props(input: &[u8]) -> Result<ManualProps, FormatError> {
    if input.is_empty() {
        return Ok(ManualProps::V1(Vec::new()));
    }
    if i32::from(input[0]) != world_format::MANUAL_PROPS_SECTION_VERSION {
        return Ok(ManualProps::Unknown(input.to_vec()));
    }
    let mut offset = 1;
    let take = |offset: &mut usize, length: usize| -> Result<&[u8], FormatError> {
        let end = offset
            .checked_add(length)
            .filter(|&end| end <= input.len())
            .ok_or(FormatError::InvalidProps("truncated section"))?;
        let result = &input[*offset..end];
        *offset = end;
        Ok(result)
    };
    let bytes = take(&mut offset, 2)?;
    let count = u16::from_le_bytes([bytes[0], bytes[1]]) as usize;
    if count > world_format::MAX_MANUAL_PROPS_PER_CHUNK as usize {
        return Err(FormatError::InvalidProps("too many props"));
    }
    let mut props = Vec::with_capacity(count);
    for _ in 0..count {
        let length = usize::from(take(&mut offset, 1)?[0]);
        let asset_id = std::str::from_utf8(take(&mut offset, length)?)
            .map_err(|_| FormatError::InvalidProps("asset id is not UTF-8"))?
            .to_owned();
        let fields = take(&mut offset, 5)?;
        props.push(ManualProp {
            asset_id,
            x: fields[0],
            z: fields[1],
            cell_x: fields[2],
            cell_z: fields[3],
            rotation: fields[4],
        });
    }
    if offset != input.len() {
        return Err(FormatError::InvalidProps("trailing section data"));
    }
    validate(&props)?;
    Ok(ManualProps::V1(props))
}

pub fn encode_manual_props(section: &ManualProps) -> Result<Vec<u8>, FormatError> {
    let ManualProps::V1(props) = section else {
        let ManualProps::Unknown(bytes) = section else {
            unreachable!()
        };
        if bytes.is_empty() || i32::from(bytes[0]) == world_format::MANUAL_PROPS_SECTION_VERSION {
            return Err(FormatError::InvalidProps("invalid unknown version"));
        }
        return Ok(bytes.clone());
    };
    validate(props)?;
    if props.is_empty() {
        return Ok(Vec::new());
    }
    let mut output = vec![world_format::MANUAL_PROPS_SECTION_VERSION as u8];
    output.extend_from_slice(&(props.len() as u16).to_le_bytes());
    for prop in props {
        output.push(prop.asset_id.len() as u8);
        output.extend_from_slice(prop.asset_id.as_bytes());
        output.extend_from_slice(&[prop.x, prop.z, prop.cell_x, prop.cell_z, prop.rotation]);
    }
    Ok(output)
}

fn validate(props: &[ManualProp]) -> Result<(), FormatError> {
    if props.len() > world_format::MAX_MANUAL_PROPS_PER_CHUNK as usize {
        return Err(FormatError::InvalidProps("too many props"));
    }
    if props.iter().any(|prop| {
        !valid_building_asset_id(&prop.asset_id)
            || prop.asset_id.len() > world_format::MAX_MANUAL_PROP_ID_BYTES as usize
            || i32::from(prop.x) >= grid::TILES_PER_CHUNK_EDGE
            || i32::from(prop.z) >= grid::TILES_PER_CHUNK_EDGE
            || i32::from(prop.cell_x) >= grid::PROP_CELLS_PER_TILE_EDGE
            || i32::from(prop.cell_z) >= grid::PROP_CELLS_PER_TILE_EDGE
            || prop.rotation > 3
    }) {
        return Err(FormatError::InvalidProps("invalid prop"));
    }
    Ok(())
}
