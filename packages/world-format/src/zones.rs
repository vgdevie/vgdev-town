//! Encoding and decoding of the per-chunk zone code section.
use crate::constants::zones;
use crate::FormatError;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ZoneSection {
    V1([u8; 256]),
    Unknown(Vec<u8>),
}

pub fn encode_zones_section(section: &ZoneSection) -> Result<Vec<u8>, FormatError> {
    match section {
        ZoneSection::V1(codes) => {
            if codes.iter().all(|&code| code == 0) {
                Ok(Vec::new())
            } else {
                let mut output = vec![crate::constants::world_format::ZONES_SECTION_VERSION as u8];
                output.extend_from_slice(codes);
                Ok(output)
            }
        }
        ZoneSection::Unknown(bytes) => {
            if bytes.is_empty()
                || i32::from(bytes[0]) == crate::constants::world_format::ZONES_SECTION_VERSION
            {
                return Err(FormatError::InvalidChunk("invalid unknown zones version"));
            }
            Ok(bytes.clone())
        }
    }
}

pub fn decode_zones_section(input: &[u8]) -> Result<ZoneSection, FormatError> {
    if input.is_empty() {
        return Ok(ZoneSection::V1([0; 256]));
    }
    if i32::from(input[0]) != crate::constants::world_format::ZONES_SECTION_VERSION {
        return Ok(ZoneSection::Unknown(input.to_vec()));
    }
    if input.len() != 1 + 256 {
        return Err(FormatError::InvalidChunk("invalid zones section length"));
    }
    let mut codes = [0; 256];
    codes.copy_from_slice(&input[1..]);
    if codes.iter().any(|&code| {
        code != 0
            && code != zones::RESIDENTIAL_LOW as u8
            && code != zones::RESIDENTIAL_MEDIUM as u8
            && code != zones::RESIDENTIAL_HIGH as u8
            && code != zones::COMMERCIAL_LOW as u8
            && code != zones::COMMERCIAL_HIGH as u8
            && code != zones::OFFICE_LOW as u8
            && code != zones::OFFICE_HIGH as u8
            && code != zones::INDUSTRIAL_LOW as u8
            && code != zones::INDUSTRIAL_HIGH as u8
            && code != zones::LOGISTICS as u8
            && code != zones::MIXED as u8
    }) {
        return Err(FormatError::InvalidChunk("invalid zone code"));
    }
    Ok(ZoneSection::V1(codes))
}
