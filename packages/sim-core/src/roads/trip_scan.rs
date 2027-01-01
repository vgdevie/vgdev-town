//! Cached scan of roads and buildings for trip demand: a refresh decodes only changed chunks.
use super::*;
use std::collections::{BTreeSet, HashMap};

#[derive(Default)]
pub(crate) struct TripScanCache {
    chunks: BTreeMap<(i32, i32), CachedChunk>,
    /// Lowest road covering each tile where a trip may start; dropped on any road change.
    access: Option<HashMap<(i32, i32), PlacedRoad>>,
    /// Chunks whose buildings changed since population last looked at them.
    building_changes: BTreeSet<(i32, i32)>,
    #[cfg(test)]
    pub(crate) decoded_chunks: u64,
}

#[derive(Default)]
struct CachedChunk {
    encoded: Vec<u8>,
    road_bytes: Vec<u8>,
    roads: Vec<PlacedRoad>,
    controls: Vec<(PlacedRoad, String)>,
    buildings: Vec<PlacedBuilding>,
    /// Trip sites of the buildings, resolved against the current roads and catalog.
    sites: Option<Vec<TripSite>>,
}

impl TripScanCache {
    /// Buildings are resolved again, for example after the asset catalog changes.
    pub(crate) fn forget_sites(&mut self) {
        for chunk in self.chunks.values_mut() {
            chunk.sites = None;
        }
    }

    /// The procedural chunk source has no roads or buildings; generation and edits
    /// record them as modified chunks, including the highway in the fog ring.
    fn sync(&mut self, modified: &HashMap<(i32, i32), Vec<u8>>) -> Result<(), WorldError> {
        let mut roads_changed = false;
        let building_changes = &mut self.building_changes;
        self.chunks.retain(|key, chunk| {
            let kept = modified.contains_key(key);
            roads_changed |= !kept && !chunk.roads.is_empty();
            if !kept && !chunk.buildings.is_empty() {
                building_changes.insert(*key);
            }
            kept
        });
        let mut result = Ok(());
        for (&(cx, cz), encoded) in modified {
            let cached = self.chunks.get(&(cx, cz));
            if cached.is_some_and(|chunk| chunk.encoded == *encoded) {
                continue;
            }
            match read_chunk(cx, cz, encoded, cached) {
                Ok((chunk, changed)) => {
                    roads_changed |= changed;
                    if cached.map_or(!chunk.buildings.is_empty(), |cached| {
                        cached.buildings != chunk.buildings
                    }) {
                        self.building_changes.insert((cx, cz));
                    }
                    self.chunks.insert((cx, cz), chunk);
                    #[cfg(test)]
                    {
                        self.decoded_chunks += 1;
                    }
                }
                Err(error) => result = Err(error),
            }
        }
        if roads_changed {
            self.access = None;
            self.forget_sites();
        }
        result
    }
}

/// Decodes one chunk; the flag says whether its roads differ from the cached ones.
fn read_chunk(
    cx: i32,
    cz: i32,
    encoded: &[u8],
    cached: Option<&CachedChunk>,
) -> Result<(CachedChunk, bool), WorldError> {
    let data =
        decode_chunk(encoded).map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    let mut chunk = CachedChunk {
        encoded: encoded.to_vec(),
        buildings: crate::growth::instances(cx, cz, &data)?,
        ..CachedChunk::default()
    };
    if let Some(cached) = cached.filter(|cached| cached.road_bytes == data.roads) {
        chunk.road_bytes = data.roads;
        chunk.roads.clone_from(&cached.roads);
        chunk.controls.clone_from(&cached.controls);
        return Ok((chunk, false));
    }
    let section = decode_roads_section(&data.roads)
        .map_err(|error| WorldError::InvalidChunk(error.to_string()))?;
    for piece in &section.pieces {
        let road = global_road_piece(cx, cz, &section, piece.clone())?.placed();
        if let Some(control) = intersection_control(&section, &road)? {
            chunk.controls.push((road.clone(), control));
        }
        chunk.roads.push(road);
    }
    let changed = cached.map_or(!chunk.roads.is_empty(), |cached| {
        cached.roads != chunk.roads
    });
    chunk.road_bytes = data.roads;
    Ok((chunk, changed))
}

struct Source {
    id: TripSourceId,
    origin: (i32, i32),
    size: (i32, i32),
    capacity: TripCapacity,
    vehicle_mix: Option<[f64; 4]>,
}

impl Source {
    fn resolve(self, access: &HashMap<(i32, i32), PlacedRoad>) -> TripSite {
        let road = trip_access_tiles(self.origin, self.size)
            .filter_map(|(x, z, distance)| Some((distance, (x, z), access.get(&(x, z))?)))
            .min()
            .map(|(_, tile, road)| (tile, lane_id_prefix(road)));
        TripSite {
            anchor: (
                f64::from(self.origin.0) + f64::from(self.size.0) / 2.0,
                f64::from(self.origin.1) + f64::from(self.size.1) / 2.0,
            ),
            id: self.id,
            resident_slots: self.capacity.residents,
            capacity: self.capacity,
            vehicle_mix: self.vehicle_mix,
            road,
        }
    }
}

fn marker_source(marker: &world_format::TripMarker) -> Source {
    let units =
        |role: usize| trip_config::UNITS_PER_MARKER_SIZE[role] as u32 * u32::from(marker.size);
    let mut capacity = TripCapacity::default();
    match marker.kind {
        TripMarkerKind::Home => capacity.residents = units(0),
        TripMarkerKind::Work => {
            capacity.jobs = units(1);
            capacity.freight = units(1);
        }
        TripMarkerKind::Shop => {
            capacity.visitors = units(2);
            capacity.freight = units(2);
        }
        TripMarkerKind::Depot => capacity.depot = units(3),
    }
    Source {
        id: TripSourceId::Marker {
            x: marker.x,
            z: marker.z,
            kind: marker.kind as u8,
            size: marker.size,
        },
        origin: (marker.x, marker.z),
        size: (1, 1),
        capacity,
        vehicle_mix: None,
    }
}

fn access_tiles<'a>(
    roads: impl Iterator<Item = &'a PlacedRoad>,
) -> Result<HashMap<(i32, i32), PlacedRoad>, WorldError> {
    let index = catalog()?;
    let mut tiles = HashMap::<(i32, i32), PlacedRoad>::new();
    for road in roads {
        if !allows_trip_access(&definition(index, road)?.profile) {
            continue;
        }
        for tile in footprint_tiles(index, road)? {
            let lowest = tiles.entry(tile).or_insert_with(|| road.clone());
            if (road.base_height, road) < (lowest.base_height, lowest) {
                lowest.clone_from(road);
            }
        }
    }
    Ok(tiles)
}

impl<S: ChunkSource> ChunkWorld<S> {
    pub(crate) fn forecast_site(
        &self,
        origin: (i32, i32),
        size: (i32, i32),
        asset_id: &str,
    ) -> Result<TripSite, WorldError> {
        let mut cache = self.trip_cache.borrow_mut();
        cache.sync(&self.modified)?;
        if cache.access.is_none() {
            cache.access = Some(access_tiles(cache.chunks.values().flat_map(|c| &c.roads))?);
        }
        Ok(Source {
            id: TripSourceId::Building {
                x: origin.0,
                z: origin.1,
                asset_id: asset_id.into(),
            },
            origin,
            size,
            capacity: TripCapacity::default(),
            vehicle_mix: None,
        }
        .resolve(cache.access.as_ref().unwrap()))
    }

    pub(crate) fn traffic_network(
        &self,
        seed: u64,
        has_active_trips: bool,
    ) -> Result<TrafficNetwork, WorldError> {
        let mut cache = self.trip_cache.borrow_mut();
        cache.sync(&self.modified)?;
        let mut roads = Vec::new();
        let mut controls = BTreeMap::new();
        for chunk in cache.chunks.values() {
            roads.extend(chunk.roads.iter().cloned());
            controls.extend(chunk.controls.iter().cloned());
        }
        let gate_candidates = roads.iter().filter(|road| {
            road.regional_id != 0
                && road.flags & crate::constants::world_format::ROAD_REGIONAL_FLAG as u8 != 0
        });
        let gates = self.group_regional_gates(seed, gate_candidates.cloned())?;
        let sites = self.trip_sites(&mut cache)?;
        let graph = if !has_active_trips
            && gates.is_empty()
            && sites.iter().all(|site| site.road.is_none())
        {
            LaneGraph::default()
        } else {
            build_lane_graph_with_controls(&roads, &controls)?
        };
        Ok(TrafficNetwork {
            graph,
            gates,
            sites,
        })
    }

    /// Trip sources alone, for building changes that leave the road graph untouched.
    pub(crate) fn current_trip_sites(&self) -> Result<Vec<TripSite>, WorldError> {
        let mut cache = self.trip_cache.borrow_mut();
        cache.sync(&self.modified)?;
        self.trip_sites(&mut cache)
    }

    /// Buildings of the chunks that changed since the previous call, or of every chunk.
    pub(crate) fn changed_buildings(
        &self,
        all: bool,
    ) -> Result<Vec<((i32, i32), Vec<PlacedBuilding>)>, WorldError> {
        let mut cache = self.trip_cache.borrow_mut();
        cache.sync(&self.modified)?;
        let mut changed = std::mem::take(&mut cache.building_changes);
        if all {
            changed = cache.chunks.keys().copied().collect();
        }
        Ok(changed
            .into_iter()
            .map(|key| {
                let buildings = cache.chunks.get(&key).map(|chunk| chunk.buildings.clone());
                (key, buildings.unwrap_or_default())
            })
            .collect())
    }

    /// Markers and buildings with a trip profile, in a deterministic order.
    fn trip_sites(&self, cache: &mut TripScanCache) -> Result<Vec<TripSite>, WorldError> {
        if self.markers.is_empty() && cache.chunks.values().all(|c| c.buildings.is_empty()) {
            return Ok(Vec::new());
        }
        if cache.access.is_none() {
            cache.access = Some(access_tiles(
                cache.chunks.values().flat_map(|chunk| &chunk.roads),
            )?);
        }
        let access = cache.access.as_ref().expect("built above");
        for chunk in cache.chunks.values_mut() {
            if chunk.sites.is_none() {
                chunk.sites = Some(
                    chunk
                        .buildings
                        .iter()
                        .filter_map(|placed| self.building_source(placed))
                        .map(|source| source.resolve(access))
                        .collect(),
                );
            }
        }
        let mut sites: Vec<_> = self
            .markers
            .iter()
            .map(|marker| marker_source(marker).resolve(access))
            .collect();
        let markers = sites.len();
        sites.extend(
            cache
                .chunks
                .values()
                .flat_map(|chunk| chunk.sites.iter().flatten().cloned()),
        );
        sites[markers..].sort_by(|a, b| a.id.cmp(&b.id));
        if let Some(population) = &self.population {
            // Only residents that moved in make trips; capacity stays the limit.
            for site in &mut sites[markers..] {
                if let TripSourceId::Building { x, z, asset_id } = &site.id {
                    site.capacity.residents = population.occupants((*x, *z), asset_id);
                }
            }
        }
        Ok(sites)
    }

    fn building_source(&self, placed: &PlacedBuilding) -> Option<Source> {
        let asset = self.growth_asset(&placed.asset_id)?;
        let profile = &asset.trip_profile;
        let logistics = asset.category == "logistics";
        let capacity = TripCapacity {
            residents: profile.residents,
            jobs: profile.jobs,
            study: asset.study_level(),
            visitors: if asset.study_level().is_some() {
                0
            } else {
                profile.visitors
            },
            depot: if logistics { profile.freight } else { 0 },
            freight: if logistics { 0 } else { profile.freight },
        };
        (capacity != TripCapacity::default()).then(|| Source {
            id: TripSourceId::Building {
                x: placed.origin.0,
                z: placed.origin.1,
                asset_id: placed.asset_id.clone(),
            },
            origin: placed.origin,
            size: placed.dimensions(),
            capacity,
            vehicle_mix: profile.vehicle_mix(),
        })
    }

    #[cfg(test)]
    pub(crate) fn decoded_trip_chunks(&self) -> u64 {
        self.trip_cache.borrow().decoded_chunks
    }
}
