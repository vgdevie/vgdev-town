use std::io::Write;
use std::mem::size_of;

use flate2::write::ZlibEncoder;
use flate2::{Compression, Decompress, FlushDecompress, Status};

use crate::constants::{edge, grid, terrain, world_format};
use crate::{
    decode_buildings_section, decode_manual_props, decode_roads_section, decode_zones_section,
};
use crate::{FormatError, SourceKind, WorldManifest};

pub const CHUNK_SIDE: usize = grid::TILES_PER_CHUNK_EDGE as usize;
pub const TILE_COUNT: usize = CHUNK_SIDE * CHUNK_SIDE;
pub const HEIGHT_COUNT: usize = TILE_COUNT * terrain::CORNERS_PER_TILE as usize;
pub const WATER_MASK_BYTES: usize = TILE_COUNT.div_ceil(u8::BITS as usize);

const MAGIC: &[u8; 4] = b"VGCH";
const FILE_HEADER_BYTES: usize = MAGIC.len() + size_of::<u16>() + size_of::<u32>();
const SECTION_HEADER_BYTES: usize = size_of::<u8>() + size_of::<u32>();
const SECTION_COUNT: usize = world_format::SECTION_ZONES as usize;
const HEIGHT_BYTES: usize = HEIGHT_COUNT * size_of::<i16>();

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
#[repr(u8)]
pub enum EdgeSide {
    North = edge::NORTH as u8,
    East = edge::EAST as u8,
    South = edge::SOUTH as u8,
    West = edge::WEST as u8,
}

impl TryFrom<u8> for EdgeSide {
    type Error = FormatError;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match i32::from(value) {
            edge::NORTH => Ok(Self::North),
            edge::EAST => Ok(Self::East),
            edge::SOUTH => Ok(Self::South),
            edge::WEST => Ok(Self::West),
            _ => Err(FormatError::InvalidChunk("invalid edge override side")),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
#[repr(u8)]
pub enum EdgeWallType {
    RetainingWall = edge::OVERRIDE_RETAINING_WALL as u8,
    Cliff = edge::OVERRIDE_CLIFF as u8,
    Quay = edge::OVERRIDE_QUAY as u8,
}

impl TryFrom<u8> for EdgeWallType {
    type Error = FormatError;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match i32::from(value) {
            edge::OVERRIDE_RETAINING_WALL => Ok(Self::RetainingWall),
            edge::OVERRIDE_CLIFF => Ok(Self::Cliff),
            edge::OVERRIDE_QUAY => Ok(Self::Quay),
            _ => Err(FormatError::InvalidChunk("invalid edge override wall type")),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct EdgeOverride {
    pub tile_index: u16,
    pub side: EdgeSide,
    pub wall_type: EdgeWallType,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChunkData {
    pub heights: [i16; HEIGHT_COUNT],
    pub surface: [u8; TILE_COUNT],
    pub edges: [u8; TILE_COUNT],
    pub edge_overrides: Vec<EdgeOverride>,
    /// One bit per tile, least significant bit first within each byte.
    pub water_mask: [u8; WATER_MASK_BYTES],
    /// Subsystem-owned bytes; their internal schemas are outside B-02.
    pub bed_overrides: Vec<u8>,
    pub roads: Vec<u8>,
    pub buildings: Vec<u8>,
    pub props: Vec<u8>,
    pub manual_props: Vec<u8>,
    pub zones: Vec<u8>,
    /// One bit per tile suppresses all procedural trees on that tile.
    pub vegetation_suppression: [u8; WATER_MASK_BYTES],
}

impl Default for ChunkData {
    fn default() -> Self {
        Self {
            heights: [0; HEIGHT_COUNT],
            surface: [0; TILE_COUNT],
            edges: [0; TILE_COUNT],
            edge_overrides: Vec::new(),
            water_mask: [0; WATER_MASK_BYTES],
            bed_overrides: Vec::new(),
            roads: Vec::new(),
            buildings: Vec::new(),
            props: Vec::new(),
            manual_props: Vec::new(),
            zones: Vec::new(),
            vegetation_suppression: [0; WATER_MASK_BYTES],
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChunkStorage {
    /// The contents match the chunk regenerated from the world's seed and preset.
    GeneratedUnchanged,
    GeneratedModified,
    Imported,
}

pub fn encode_chunk_for_storage(
    manifest: &WorldManifest,
    chunk: &ChunkData,
    storage: ChunkStorage,
) -> Result<Option<Vec<u8>>, FormatError> {
    manifest.validate()?;
    if manifest.source.kind == SourceKind::Imported && storage != ChunkStorage::Imported {
        return Err(FormatError::InvalidManifest(
            "imported worlds require imported chunks",
        ));
    }
    if storage == ChunkStorage::GeneratedUnchanged
        && chunk.edge_overrides.is_empty()
        && chunk.vegetation_suppression.iter().all(|byte| *byte == 0)
        && chunk.manual_props.is_empty()
        && chunk.zones.is_empty()
    {
        return Ok(None);
    }
    encode_chunk(chunk).map(Some)
}

pub fn encode_chunk(chunk: &ChunkData) -> Result<Vec<u8>, FormatError> {
    let edge_overrides = encode_edge_overrides(&chunk.edge_overrides)?;
    validate_edge_override_edges(chunk)?;
    let water_len = WATER_MASK_BYTES
        .checked_add(chunk.bed_overrides.len())
        .ok_or(FormatError::DataTooLarge("chunk"))?;
    let lengths = [
        HEIGHT_BYTES,
        TILE_COUNT,
        TILE_COUNT,
        water_len,
        chunk.roads.len(),
        chunk.buildings.len(),
        chunk.props.len(),
        edge_overrides.len(),
        WATER_MASK_BYTES,
        chunk.manual_props.len(),
        chunk.zones.len(),
    ];
    let payload_len = lengths.iter().try_fold(0usize, |total, length| {
        total
            .checked_add(SECTION_HEADER_BYTES)?
            .checked_add(*length)
    });
    let payload_len = payload_len.ok_or(FormatError::DataTooLarge("chunk"))?;
    if payload_len > world_format::MAX_CHUNK_DATA_BYTES as usize {
        return Err(FormatError::DataTooLarge("chunk"));
    }
    if !chunk.roads.is_empty() {
        decode_roads_section(&chunk.roads)?;
    }
    decode_buildings_section(&chunk.buildings)?;
    decode_manual_props(&chunk.manual_props)?;
    decode_zones_section(&chunk.zones)?;

    let mut payload = Vec::with_capacity(payload_len);
    write_header(&mut payload, world_format::SECTION_HEIGHTS, HEIGHT_BYTES)?;
    for height in chunk.heights {
        payload.extend_from_slice(&height.to_le_bytes());
    }
    write_section(&mut payload, world_format::SECTION_SURFACE, &chunk.surface)?;
    write_section(&mut payload, world_format::SECTION_EDGES, &chunk.edges)?;
    write_header(&mut payload, world_format::SECTION_WATER, water_len)?;
    payload.extend_from_slice(&chunk.water_mask);
    payload.extend_from_slice(&chunk.bed_overrides);
    write_section(&mut payload, world_format::SECTION_ROADS, &chunk.roads)?;
    write_section(
        &mut payload,
        world_format::SECTION_BUILDINGS,
        &chunk.buildings,
    )?;
    write_section(&mut payload, world_format::SECTION_PROPS, &chunk.props)?;
    write_section(
        &mut payload,
        world_format::SECTION_EDGE_OVERRIDES,
        &edge_overrides,
    )?;
    write_section(
        &mut payload,
        world_format::SECTION_VEGETATION_SUPPRESSION,
        &chunk.vegetation_suppression,
    )?;
    write_section(
        &mut payload,
        world_format::SECTION_MANUAL_PROPS,
        &chunk.manual_props,
    )?;
    write_section(&mut payload, world_format::SECTION_ZONES, &chunk.zones)?;

    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(&payload)?;
    let compressed = encoder.finish()?;
    if compressed.len() + FILE_HEADER_BYTES > world_format::MAX_ENCODED_CHUNK_BYTES as usize {
        return Err(FormatError::DataTooLarge("encoded chunk"));
    }
    let mut result = Vec::with_capacity(FILE_HEADER_BYTES + compressed.len());
    result.extend_from_slice(MAGIC);
    result.extend_from_slice(&(world_format::CHUNK_VERSION as u16).to_le_bytes());
    result.extend_from_slice(&(payload_len as u32).to_le_bytes());
    result.extend_from_slice(&compressed);
    Ok(result)
}

pub fn decode_chunk(input: &[u8]) -> Result<ChunkData, FormatError> {
    if input.len() > world_format::MAX_ENCODED_CHUNK_BYTES as usize {
        return Err(FormatError::DataTooLarge("encoded chunk"));
    }
    if input.len() < FILE_HEADER_BYTES || &input[..MAGIC.len()] != MAGIC {
        return Err(FormatError::InvalidChunk("missing chunk header"));
    }
    let version = u16::from_le_bytes([input[MAGIC.len()], input[MAGIC.len() + 1]]);
    if version != world_format::CHUNK_VERSION as u16
        && version != world_format::ZONES_CHUNK_VERSION as u16
        && version != world_format::MANUAL_PROPS_CHUNK_VERSION as u16
        && version != world_format::VEGETATION_CHUNK_VERSION as u16
        && version != world_format::EDGE_OVERRIDES_CHUNK_VERSION as u16
        && version != world_format::LEGACY_CHUNK_VERSION as u16
    {
        return Err(FormatError::UnsupportedVersion(u32::from(version)));
    }
    let length_offset = MAGIC.len() + size_of::<u16>();
    let payload_len = u32::from_le_bytes(
        input[length_offset..FILE_HEADER_BYTES]
            .try_into()
            .expect("the file header has a fixed length"),
    ) as usize;
    if payload_len > world_format::MAX_CHUNK_DATA_BYTES as usize {
        return Err(FormatError::DataTooLarge("chunk"));
    }
    let compressed = &input[FILE_HEADER_BYTES..];
    let mut payload = vec![0; payload_len + 1];
    let mut decoder = Decompress::new(true);
    let status = decoder.decompress(compressed, &mut payload, FlushDecompress::Finish)?;
    if status != Status::StreamEnd
        || decoder.total_out() != payload_len as u64
        || decoder.total_in() != compressed.len() as u64
    {
        return Err(FormatError::InvalidChunk(
            "incomplete or trailing compressed data",
        ));
    }
    payload.truncate(payload_len);
    decode_sections(&payload, version)
}

fn write_header(output: &mut Vec<u8>, id: i32, length: usize) -> Result<(), FormatError> {
    let length = u32::try_from(length).map_err(|_| FormatError::DataTooLarge("chunk section"))?;
    output.push(id as u8);
    output.extend_from_slice(&length.to_le_bytes());
    Ok(())
}

fn write_section(output: &mut Vec<u8>, id: i32, bytes: &[u8]) -> Result<(), FormatError> {
    write_header(output, id, bytes.len())?;
    output.extend_from_slice(bytes);
    Ok(())
}

fn decode_sections(payload: &[u8], version: u16) -> Result<ChunkData, FormatError> {
    let mut position = 0;
    let mut sections: [Option<&[u8]>; SECTION_COUNT] = [None; SECTION_COUNT];
    while position < payload.len() {
        let header = take(payload, &mut position, SECTION_HEADER_BYTES)?;
        let id = i32::from(header[0]);
        let length = u32::from_le_bytes(
            header[1..]
                .try_into()
                .expect("the section header has a fixed length"),
        ) as usize;
        let bytes = take(payload, &mut position, length)?;
        let slot = match id {
            world_format::SECTION_HEIGHTS => 0,
            world_format::SECTION_SURFACE => 1,
            world_format::SECTION_EDGES => 2,
            world_format::SECTION_WATER => 3,
            world_format::SECTION_ROADS => 4,
            world_format::SECTION_BUILDINGS => 5,
            world_format::SECTION_PROPS => 6,
            world_format::SECTION_EDGE_OVERRIDES
                if version >= world_format::EDGE_OVERRIDES_CHUNK_VERSION as u16 =>
            {
                7
            }
            world_format::SECTION_EDGE_OVERRIDES => {
                return Err(FormatError::InvalidChunk(
                    "edge overrides are not supported by this chunk version",
                ))
            }
            world_format::SECTION_VEGETATION_SUPPRESSION
                if version >= world_format::VEGETATION_CHUNK_VERSION as u16 =>
            {
                8
            }
            world_format::SECTION_MANUAL_PROPS
                if version >= world_format::MANUAL_PROPS_CHUNK_VERSION as u16 =>
            {
                9
            }
            world_format::SECTION_ZONES if version == world_format::ZONES_CHUNK_VERSION as u16 => {
                10
            }
            world_format::SECTION_ZONES => {
                return Err(FormatError::InvalidChunk(
                    "zones are not supported by this chunk version",
                ));
            }
            _ => return Err(FormatError::InvalidChunk("unknown section")),
        };
        if sections[slot].replace(bytes).is_some() {
            return Err(FormatError::InvalidChunk("duplicate section"));
        }
    }
    let required_sections = if version == world_format::LEGACY_CHUNK_VERSION as u16 {
        world_format::SECTION_PROPS as usize
    } else if version == world_format::ZONES_CHUNK_VERSION as u16 {
        SECTION_COUNT
    } else if version == world_format::MANUAL_PROPS_CHUNK_VERSION as u16 {
        world_format::SECTION_MANUAL_PROPS as usize
    } else if version == world_format::EDGE_OVERRIDES_CHUNK_VERSION as u16 {
        world_format::SECTION_EDGE_OVERRIDES as usize
    } else if version == world_format::VEGETATION_CHUNK_VERSION as u16 {
        world_format::SECTION_VEGETATION_SUPPRESSION as usize
    } else {
        SECTION_COUNT
    };
    if sections[..required_sections].iter().any(Option::is_none) {
        return Err(FormatError::InvalidChunk("missing section"));
    }
    let get = |index: usize| sections[index].ok_or(FormatError::InvalidChunk("missing section"));
    let heights = get(0)?;
    let surface = get(1)?;
    let edges = get(2)?;
    let water = get(3)?;
    if heights.len() != HEIGHT_BYTES
        || surface.len() != TILE_COUNT
        || edges.len() != TILE_COUNT
        || water.len() < WATER_MASK_BYTES
    {
        return Err(FormatError::InvalidChunk("invalid section length"));
    }

    let mut chunk = ChunkData::default();
    for (height, bytes) in chunk
        .heights
        .iter_mut()
        .zip(heights.chunks_exact(size_of::<i16>()))
    {
        *height = i16::from_le_bytes([bytes[0], bytes[1]]);
    }
    chunk.surface.copy_from_slice(surface);
    chunk.edges.copy_from_slice(edges);
    chunk.water_mask.copy_from_slice(&water[..WATER_MASK_BYTES]);
    chunk.bed_overrides = water[WATER_MASK_BYTES..].to_vec();
    chunk.roads = get(4)?.to_vec();
    if !chunk.roads.is_empty() {
        decode_roads_section(&chunk.roads)?;
    }
    chunk.buildings = get(5)?.to_vec();
    decode_buildings_section(&chunk.buildings)?;
    chunk.props = get(6)?.to_vec();
    if version >= world_format::EDGE_OVERRIDES_CHUNK_VERSION as u16 {
        chunk.edge_overrides = decode_edge_overrides(get(7)?)?;
        validate_edge_override_edges(&chunk)?;
    }
    if version >= world_format::VEGETATION_CHUNK_VERSION as u16 {
        let suppression = get(8)?;
        if suppression.len() != WATER_MASK_BYTES {
            return Err(FormatError::InvalidChunk(
                "invalid vegetation suppression length",
            ));
        }
        chunk.vegetation_suppression.copy_from_slice(suppression);
    }
    if version >= world_format::MANUAL_PROPS_CHUNK_VERSION as u16 {
        chunk.manual_props = get(9)?.to_vec();
        decode_manual_props(&chunk.manual_props)?;
    }
    if version >= world_format::ZONES_CHUNK_VERSION as u16 {
        chunk.zones = get(10)?.to_vec();
        decode_zones_section(&chunk.zones)?;
    }
    Ok(chunk)
}

fn encode_edge_overrides(overrides: &[EdgeOverride]) -> Result<Vec<u8>, FormatError> {
    if overrides.len() > world_format::MAX_EDGE_OVERRIDES_PER_CHUNK as usize {
        return Err(FormatError::InvalidChunk("too many edge overrides"));
    }
    let mut sorted = overrides.to_vec();
    sorted.sort_unstable_by_key(|entry| (entry.tile_index, entry.side));
    if sorted.windows(2).any(|entries| {
        entries[0].tile_index == entries[1].tile_index && entries[0].side == entries[1].side
    }) {
        return Err(FormatError::InvalidChunk("duplicate edge override"));
    }
    let mut bytes =
        Vec::with_capacity(sorted.len() * world_format::EDGE_OVERRIDE_ENTRY_BYTES as usize);
    for entry in sorted {
        if usize::from(entry.tile_index) >= TILE_COUNT {
            return Err(FormatError::InvalidChunk(
                "edge override tile is out of range",
            ));
        }
        bytes.extend_from_slice(&entry.tile_index.to_le_bytes());
        bytes.push(entry.side as u8);
        bytes.push(entry.wall_type as u8);
    }
    Ok(bytes)
}

fn decode_edge_overrides(input: &[u8]) -> Result<Vec<EdgeOverride>, FormatError> {
    let entry_bytes = world_format::EDGE_OVERRIDE_ENTRY_BYTES as usize;
    if input.len() % entry_bytes != 0
        || input.len() / entry_bytes > world_format::MAX_EDGE_OVERRIDES_PER_CHUNK as usize
    {
        return Err(FormatError::InvalidChunk(
            "invalid edge override section length",
        ));
    }
    let mut seen = [false; TILE_COUNT * edge::SIDES_PER_TILE as usize];
    input
        .chunks_exact(entry_bytes)
        .map(|entry| {
            let tile_index = u16::from_le_bytes([entry[0], entry[1]]);
            if usize::from(tile_index) >= TILE_COUNT {
                return Err(FormatError::InvalidChunk(
                    "edge override tile is out of range",
                ));
            }
            let side = EdgeSide::try_from(entry[2])?;
            let wall_type = EdgeWallType::try_from(entry[3])?;
            let key = usize::from(tile_index) * edge::SIDES_PER_TILE as usize + side as usize;
            if std::mem::replace(&mut seen[key], true) {
                return Err(FormatError::InvalidChunk("duplicate edge override"));
            }
            Ok(EdgeOverride {
                tile_index,
                side,
                wall_type,
            })
        })
        .collect()
}

fn validate_edge_override_edges(chunk: &ChunkData) -> Result<(), FormatError> {
    let bits = terrain::EDGE_BITS_PER_SIDE as usize;
    let side_mask = (1u8 << bits) - 1;
    for entry in &chunk.edge_overrides {
        let flags = chunk.edges[usize::from(entry.tile_index)];
        let kind = (flags >> (entry.side as usize * bits)) & side_mask;
        if kind == terrain::EDGE_NONE as u8 || kind > terrain::EDGE_RETAINING_WALL as u8 {
            return Err(FormatError::InvalidChunk(
                "edge override references a missing or invalid edge",
            ));
        }
    }
    Ok(())
}

fn take<'a>(input: &'a [u8], position: &mut usize, length: usize) -> Result<&'a [u8], FormatError> {
    let end = position
        .checked_add(length)
        .filter(|&end| end <= input.len())
        .ok_or(FormatError::InvalidChunk("truncated section"))?;
    let result = &input[*position..end];
    *position = end;
    Ok(result)
}
