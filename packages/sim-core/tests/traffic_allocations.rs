use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use sim_core::constants::traffic::DEFAULT_AGENT_CAPACITY;
use sim_core::road_catalog::RoadLaneType;
use sim_core::roads::{GraphConnection, GraphConnectionKind, GraphLane, GraphPoint, LaneGraph};
use sim_core::traffic::TrafficSimulation;

struct CountingAllocator;

static COUNTING: AtomicBool = AtomicBool::new(false);
static ALLOCATIONS: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if COUNTING.load(Ordering::Relaxed) {
            ALLOCATIONS.fetch_add(1, Ordering::Relaxed);
        }
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        unsafe { System.dealloc(pointer, layout) }
    }

    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        if COUNTING.load(Ordering::Relaxed) {
            ALLOCATIONS.fetch_add(1, Ordering::Relaxed);
        }
        unsafe { System.realloc(pointer, layout, size) }
    }
}

#[global_allocator]
static GLOBAL: CountingAllocator = CountingAllocator;

#[test]
fn traffic_tick_does_not_allocate() {
    let graph = LaneGraph {
        lanes: vec![GraphLane {
            id: "lane-0".into(),
            road_id: "road-0".into(),
            profile: "street".into(),
            lane_type: RoadLaneType::Drive,
            speed_kmh: 50.0,
            priority: 1,
            points: vec![
                GraphPoint {
                    x: 0.0,
                    y: 0.0,
                    z: 0.0,
                },
                GraphPoint {
                    x: 300_000.0,
                    y: 0.0,
                    z: 0.0,
                },
            ],
            kink45: false,
            closed: false,
            region: [0, 0],
        }],
        ..LaneGraph::default()
    };
    let mut highway = graph.lanes[0].clone();
    highway.profile = "highway".into();
    let mut ramp = highway.clone();
    ramp.profile = "ramp".into();
    ramp.id = "ramp".into();
    for point in &mut ramp.points {
        point.z += 4.0;
    }
    let mut merge = TrafficSimulation::new(
        LaneGraph {
            connections: vec![GraphConnection {
                from_lane: ramp.id.clone(),
                to_lane: highway.id.clone(),
                kind: GraphConnectionKind::LaneChange,
            }],
            lanes: vec![highway, ramp],
            ..LaneGraph::default()
        },
        0,
        1,
    )
    .unwrap();
    assert_eq!(merge.spawn_random(1), 1);
    let mut simulation = TrafficSimulation::new(graph, 7, DEFAULT_AGENT_CAPACITY as usize).unwrap();
    assert_eq!(
        simulation.spawn_random(DEFAULT_AGENT_CAPACITY as usize),
        DEFAULT_AGENT_CAPACITY as usize
    );
    // Let the first route-tree cache miss finish before measuring steady-state ticks.
    for _ in 0..4 {
        merge.tick().unwrap();
    }

    ALLOCATIONS.store(0, Ordering::Relaxed);
    COUNTING.store(true, Ordering::Relaxed);
    let tick_result = simulation.tick();
    let merge_result = merge.tick();
    COUNTING.store(false, Ordering::Relaxed);

    assert!(tick_result.is_ok());
    assert!(merge_result.is_ok());
    assert_eq!(merge.merge_metrics().completed, 1);
    assert_eq!(ALLOCATIONS.load(Ordering::Relaxed), 0);
    let stats = simulation.tick_stats();
    assert_eq!(stats.ticks, 1);
    assert!(stats.tick_ms_avg >= 0.0);
    assert!(
        stats.trip_generation_ms
            + stats.route_queue_ms
            + stats.ordering_ms
            + stats.lane_changes_ms
            + stats.movement_ms
            + stats.intersections_ms
            + stats.frame_build_ms
            <= stats.tick_ms_avg * 2.0 + f64::EPSILON
    );
}
