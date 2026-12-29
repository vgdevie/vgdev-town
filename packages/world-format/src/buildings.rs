//! Binary encoding, decoding and validation of the chunk buildings section.
use crate::constants::{building, grid};
use crate::FormatError;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BuildingInstance {
    pub id_index: u16,
    pub x: u8,
    pub z: u8,
    pub width: u8,
    pub depth: u8,
    pub rotation: u8,
    pub base_height: i16,
    pub flags: u8,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BuildingSection {
    V1 {
        ids: Vec<String>,
        instances: Vec<BuildingInstance>,
    },
    Unknown(Vec<u8>),
}

pub fn valid_building_asset_id(id: &str) -> bool {
    fn component(value: &str) -> bool {
        !value.is_empty()
            && value
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
    }
    let Some((namespace, path)) = id.split_once(':') else {
        return false;
    };
    let Some((category, name)) = path.split_once('/') else {
        return false;
    };
    let mut namespace_parts = namespace.split('.');
    let valid_namespace = namespace_parts.next().is_some_and(component)
        && namespace_parts.next().is_none_or(component)
        && namespace_parts.next().is_none();
    valid_namespace
        && component(category)
        && component(name)
        && id.len() <= building::MAX_ID_BYTES as usize
}

pub fn encode_buildings_section(section: &BuildingSection) -> Result<Vec<u8>, FormatError> {
    let BuildingSection::V1 { ids, instances } = section else {
        let BuildingSection::Unknown(bytes) = section else {
            unreachable!()
        };
        if bytes.is_empty() || i32::from(bytes[0]) == building::SECTION_VERSION {
            return Err(FormatError::InvalidBuildings("invalid unknown version"));
        }
        return Ok(bytes.clone());
    };
    validate(ids, instances)?;
    if ids.is_empty() && instances.is_empty() {
        return Ok(Vec::new());
    }
    let mut output = vec![building::SECTION_VERSION as u8];
    output.extend_from_slice(&(ids.len() as u16).to_le_bytes());
    for id in ids {
        output.push(id.len() as u8);
        output.extend_from_slice(id.as_bytes());
    }
    output.extend_from_slice(&(instances.len() as u16).to_le_bytes());
    for instance in instances {
        output.extend_from_slice(&instance.id_index.to_le_bytes());
        output.extend_from_slice(&[
            instance.x,
            instance.z,
            instance.width,
            instance.depth,
            instance.rotation,
        ]);
        output.extend_from_slice(&instance.base_height.to_le_bytes());
        output.push(instance.flags);
    }
    Ok(output)
}

pub fn decode_buildings_section(input: &[u8]) -> Result<BuildingSection, FormatError> {
    if input.is_empty() {
        return Ok(BuildingSection::V1 {
            ids: Vec::new(),
            instances: Vec::new(),
        });
    }
    if i32::from(input[0]) != building::SECTION_VERSION {
        return Ok(BuildingSection::Unknown(input.to_vec()));
    }
    let mut cursor = Cursor {
        bytes: input,
        offset: 1,
    };
    let id_count = usize::from(cursor.u16()?);
    let mut ids = Vec::with_capacity(id_count);
    for _ in 0..id_count {
        let length = usize::from(cursor.u8()?);
        let id = std::str::from_utf8(cursor.take(length)?)
            .map_err(|_| FormatError::InvalidBuildings("asset id is not UTF-8"))?;
        ids.push(id.to_owned());
    }
    let count = usize::from(cursor.u16()?);
    if count > building::MAX_BUILDINGS_PER_CHUNK as usize {
        return Err(FormatError::InvalidBuildings("too many buildings"));
    }
    let mut instances = Vec::with_capacity(count);
    for _ in 0..count {
        instances.push(BuildingInstance {
            id_index: cursor.u16()?,
            x: cursor.u8()?,
            z: cursor.u8()?,
            width: cursor.u8()?,
            depth: cursor.u8()?,
            rotation: cursor.u8()?,
            base_height: cursor.i16()?,
            flags: cursor.u8()?,
        });
    }
    if cursor.offset != input.len() {
        return Err(FormatError::InvalidBuildings("trailing section data"));
    }
    validate(&ids, &instances)?;
    Ok(BuildingSection::V1 { ids, instances })
}

fn validate(ids: &[String], instances: &[BuildingInstance]) -> Result<(), FormatError> {
    if ids.len() > u16::MAX as usize {
        return Err(FormatError::InvalidBuildings("too many asset ids"));
    }
    if ids.iter().any(|id| !valid_building_asset_id(id)) {
        return Err(FormatError::InvalidBuildings("invalid asset id"));
    }
    if instances.len() > building::MAX_BUILDINGS_PER_CHUNK as usize {
        return Err(FormatError::InvalidBuildings("too many buildings"));
    }
    if instances.iter().any(|instance| {
        usize::from(instance.id_index) >= ids.len()
            || i32::from(instance.x) >= grid::TILES_PER_CHUNK_EDGE
            || i32::from(instance.z) >= grid::TILES_PER_CHUNK_EDGE
            || instance.width == 0
            || i32::from(instance.width) > building::MAX_FOOTPRINT_TILES
            || instance.depth == 0
            || i32::from(instance.depth) > building::MAX_FOOTPRINT_TILES
            || instance.rotation > 3
    }) {
        return Err(FormatError::InvalidBuildings("invalid building instance"));
    }
    Ok(())
}

struct Cursor<'a> {
    bytes: &'a [u8],
    offset: usize,
}

impl<'a> Cursor<'a> {
    fn take(&mut self, length: usize) -> Result<&'a [u8], FormatError> {
        let end = self
            .offset
            .checked_add(length)
            .filter(|&end| end <= self.bytes.len())
            .ok_or(FormatError::InvalidBuildings("truncated section"))?;
        let result = &self.bytes[self.offset..end];
        self.offset = end;
        Ok(result)
    }

    fn u8(&mut self) -> Result<u8, FormatError> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> Result<u16, FormatError> {
        let bytes = self.take(2)?;
        Ok(u16::from_le_bytes([bytes[0], bytes[1]]))
    }

    fn i16(&mut self) -> Result<i16, FormatError> {
        let bytes = self.take(2)?;
        Ok(i16::from_le_bytes([bytes[0], bytes[1]]))
    }
}
