//! Binary encoding, decoding and validation of the chunk roads section.
use crate::constants::{grid, world_format};
use crate::FormatError;

const NO_OVERRIDES_INDEX: u16 = world_format::NO_ROAD_OVERRIDES_INDEX as u16;

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct RoadSection {
    pub ids: Vec<String>,
    pub pieces: Vec<RoadPieceInstance>,
    pub overrides: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoadPieceInstance {
    pub id_index: u16,
    pub x: u8,
    pub z: u8,
    pub rot_mirror: u8,
    pub base_height: i16,
    pub flags: u8,
    pub regional_id: u16,
    pub overrides_index: u16,
}

pub fn encode_roads_section(section: &RoadSection) -> Result<Vec<u8>, FormatError> {
    validate(section)?;
    if section.ids.is_empty() && section.pieces.is_empty() && section.overrides.is_empty() {
        return Ok(Vec::new());
    }

    let mut output = Vec::new();
    output.push(world_format::ROADS_SECTION_VERSION as u8);
    write_count(&mut output, section.ids.len())?;
    for id in &section.ids {
        output.push(id.len() as u8);
        output.extend_from_slice(id.as_bytes());
    }
    write_count(&mut output, section.pieces.len())?;
    for piece in &section.pieces {
        output.extend_from_slice(&piece.id_index.to_le_bytes());
        output.extend_from_slice(&[piece.x, piece.z, piece.rot_mirror]);
        output.extend_from_slice(&piece.base_height.to_le_bytes());
        output.push(piece.flags);
        output.extend_from_slice(&piece.regional_id.to_le_bytes());
        output.extend_from_slice(&piece.overrides_index.to_le_bytes());
    }
    write_count(&mut output, section.overrides.len())?;
    for value in &section.overrides {
        let bytes = value.as_bytes();
        write_count(&mut output, bytes.len())?;
        output.extend_from_slice(bytes);
    }
    Ok(output)
}

pub fn decode_roads_section(input: &[u8]) -> Result<RoadSection, FormatError> {
    if input.is_empty() {
        return Ok(RoadSection::default());
    }
    let mut cursor = Cursor::new(input);
    let version = cursor.read_u8()?;
    if i32::from(version) != world_format::ROADS_SECTION_VERSION {
        return Err(FormatError::InvalidRoads("unsupported section version"));
    }

    let id_count = cursor.read_u16()? as usize;
    let mut ids = Vec::with_capacity(id_count);
    for _ in 0..id_count {
        let length = usize::from(cursor.read_u8()?);
        let value = std::str::from_utf8(cursor.take(length)?)
            .map_err(|_| FormatError::InvalidRoads("piece id is not UTF-8"))?;
        ids.push(value.to_owned());
    }

    let piece_count = cursor.read_u16()? as usize;
    if piece_count > world_format::MAX_ROAD_PIECES_PER_CHUNK as usize {
        return Err(FormatError::InvalidRoads("too many pieces"));
    }
    let mut pieces = Vec::with_capacity(piece_count);
    for _ in 0..piece_count {
        pieces.push(RoadPieceInstance {
            id_index: cursor.read_u16()?,
            x: cursor.read_u8()?,
            z: cursor.read_u8()?,
            rot_mirror: cursor.read_u8()?,
            base_height: cursor.read_i16()?,
            flags: cursor.read_u8()?,
            regional_id: cursor.read_u16()?,
            overrides_index: cursor.read_u16()?,
        });
    }

    let override_count = cursor.read_u16()? as usize;
    let mut overrides = Vec::with_capacity(override_count);
    let mut override_bytes = 0usize;
    for _ in 0..override_count {
        let length = usize::from(cursor.read_u16()?);
        override_bytes = override_bytes
            .checked_add(length)
            .ok_or(FormatError::InvalidRoads("overrides are too large"))?;
        if override_bytes > world_format::MAX_ROAD_OVERRIDES_BYTES as usize {
            return Err(FormatError::InvalidRoads("overrides are too large"));
        }
        let value = std::str::from_utf8(cursor.take(length)?)
            .map_err(|_| FormatError::InvalidRoads("override is not UTF-8"))?;
        overrides.push(value.to_owned());
    }
    if !cursor.is_empty() {
        return Err(FormatError::InvalidRoads("trailing section data"));
    }

    let section = RoadSection {
        ids,
        pieces,
        overrides,
    };
    validate(&section)?;
    Ok(section)
}

fn validate(section: &RoadSection) -> Result<(), FormatError> {
    if section.pieces.len() > world_format::MAX_ROAD_PIECES_PER_CHUNK as usize {
        return Err(FormatError::InvalidRoads("too many pieces"));
    }
    if section
        .ids
        .iter()
        .any(|id| id.is_empty() || id.len() > world_format::MAX_ROAD_ID_BYTES as usize)
    {
        return Err(FormatError::InvalidRoads("piece id length is out of range"));
    }
    if section
        .pieces
        .iter()
        .any(|piece| usize::from(piece.id_index) >= section.ids.len())
    {
        return Err(FormatError::InvalidRoads("piece id index is out of range"));
    }
    let chunk_side = grid::TILES_PER_CHUNK_EDGE as u8;
    if section
        .pieces
        .iter()
        .any(|piece| piece.x >= chunk_side || piece.z >= chunk_side)
    {
        return Err(FormatError::InvalidRoads(
            "piece anchor is outside the chunk",
        ));
    }
    if section.overrides.len() > u16::MAX as usize {
        return Err(FormatError::InvalidRoads("too many overrides"));
    }
    let override_bytes = section.overrides.iter().try_fold(0usize, |total, value| {
        serde_json::from_str::<serde_json::Value>(value)
            .map_err(|_| FormatError::InvalidRoads("override is not valid JSON"))?;
        total
            .checked_add(value.len())
            .ok_or(FormatError::InvalidRoads("overrides are too large"))
    })?;
    if override_bytes > world_format::MAX_ROAD_OVERRIDES_BYTES as usize {
        return Err(FormatError::InvalidRoads("overrides are too large"));
    }
    if section.pieces.iter().any(|piece| {
        piece.overrides_index != NO_OVERRIDES_INDEX
            && usize::from(piece.overrides_index) >= section.overrides.len()
    }) {
        return Err(FormatError::InvalidRoads(
            "piece overrides index is out of range",
        ));
    }
    Ok(())
}

fn write_count(output: &mut Vec<u8>, count: usize) -> Result<(), FormatError> {
    let count =
        u16::try_from(count).map_err(|_| FormatError::InvalidRoads("count is too large"))?;
    output.extend_from_slice(&count.to_le_bytes());
    Ok(())
}

struct Cursor<'a> {
    bytes: &'a [u8],
    position: usize,
}

impl<'a> Cursor<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, position: 0 }
    }

    fn take(&mut self, length: usize) -> Result<&'a [u8], FormatError> {
        let end = self
            .position
            .checked_add(length)
            .filter(|&end| end <= self.bytes.len())
            .ok_or(FormatError::InvalidRoads("truncated section"))?;
        let value = &self.bytes[self.position..end];
        self.position = end;
        Ok(value)
    }

    fn read_u8(&mut self) -> Result<u8, FormatError> {
        Ok(self.take(1)?[0])
    }

    fn read_u16(&mut self) -> Result<u16, FormatError> {
        Ok(u16::from_le_bytes(
            self.take(2)?.try_into().expect("fixed-width value"),
        ))
    }

    fn read_i16(&mut self) -> Result<i16, FormatError> {
        Ok(i16::from_le_bytes(
            self.take(2)?.try_into().expect("fixed-width value"),
        ))
    }

    fn is_empty(&self) -> bool {
        self.position == self.bytes.len()
    }
}
