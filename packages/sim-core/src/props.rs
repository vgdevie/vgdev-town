use world_format::{decode_manual_props, encode_manual_props, ChunkData, ManualProps, CHUNK_SIDE};

use crate::world::{EditRejection, WorldError};

/// Prepare removal on a working chunk, without committing it or modifying history.
pub fn remove_manual_props_in_chunk(
    chunk: &mut ChunkData,
    min: (u8, u8),
    max: (u8, u8),
) -> Result<usize, WorldError> {
    if min.0 > max.0
        || min.1 > max.1
        || usize::from(max.0) >= CHUNK_SIDE
        || usize::from(max.1) >= CHUNK_SIDE
    {
        return Err(WorldError::InvalidEdit(
            "invalid local prop removal area".into(),
        ));
    }
    if !chunk.props.is_empty() {
        return Err(WorldError::EditRejected(
            EditRejection::UnsupportedPropsVersion,
        ));
    }
    let section = decode_manual_props(&chunk.manual_props)
        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    let ManualProps::V1(mut props) = section else {
        return Err(WorldError::EditRejected(
            EditRejection::UnsupportedPropsVersion,
        ));
    };
    let previous = props.len();
    props.retain(|prop| prop.x < min.0 || prop.x > max.0 || prop.z < min.1 || prop.z > max.1);
    let removed = previous - props.len();
    if removed != 0 {
        chunk.manual_props = encode_manual_props(&ManualProps::V1(props))
            .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terrain_edit::ChunkEdit;
    use crate::world::{ChunkWorld, FlatSource, WorldBounds};
    use world_format::{decode_chunk, encode_chunk, ManualProp};

    fn prop(x: u8, z: u8) -> ManualProp {
        ManualProp {
            asset_id: "core:prop/tree".into(),
            x,
            z,
            cell_x: 0,
            cell_z: 0,
            rotation: 0,
        }
    }

    #[test]
    fn removal_can_be_combined_into_one_history_step_across_chunks() {
        let bounds = WorldBounds {
            min_x: -16,
            min_z: 0,
            max_x: 15,
            max_z: 15,
        };
        let mut world = ChunkWorld::new(bounds, FlatSource::new().unwrap()).unwrap();
        let mut edits = Vec::new();
        for (cx, x) in [(-1, 15), (0, 0)] {
            let mut chunk = ChunkData {
                manual_props: encode_manual_props(&ManualProps::V1(vec![prop(x, 0), prop(x, 1)]))
                    .unwrap(),
                ..ChunkData::default()
            };
            let before = encode_chunk(&chunk).unwrap();
            world.put(cx, 0, before.clone()).unwrap();
            assert_eq!(
                remove_manual_props_in_chunk(&mut chunk, (x, 0), (x, 0)).unwrap(),
                1
            );
            let after = encode_chunk(&chunk).unwrap();
            world.put(cx, 0, after.clone()).unwrap();
            edits.push(ChunkEdit {
                cx,
                cz: 0,
                before,
                after,
            });
        }
        world.push_history(edits.clone());
        world.release(-1, 0);
        assert_eq!(world.undo().unwrap(), vec![(-1, 0), (0, 0)]);
        for edit in &edits {
            assert_eq!(world.get(edit.cx, edit.cz).unwrap(), edit.before);
        }
        world.release(0, 0);
        assert_eq!(world.redo().unwrap(), vec![(-1, 0), (0, 0)]);
        for edit in &edits {
            assert_eq!(world.get(edit.cx, edit.cz).unwrap(), edit.after);
            let chunk = decode_chunk(&edit.after).unwrap();
            assert_eq!(
                decode_manual_props(&chunk.manual_props).unwrap(),
                ManualProps::V1(vec![prop(if edit.cx == -1 { 15 } else { 0 }, 1)])
            );
        }
    }

    #[test]
    fn opaque_data_is_rejected_without_modification() {
        for (legacy, manual) in [(vec![1, 2], vec![]), (vec![], vec![99, 2])] {
            let mut chunk = ChunkData {
                props: legacy,
                manual_props: manual,
                ..ChunkData::default()
            };
            let before = chunk.clone();
            assert_eq!(
                remove_manual_props_in_chunk(&mut chunk, (0, 0), (15, 15)),
                Err(WorldError::EditRejected(
                    EditRejection::UnsupportedPropsVersion
                ))
            );
            assert_eq!(chunk, before);
        }
    }
}
