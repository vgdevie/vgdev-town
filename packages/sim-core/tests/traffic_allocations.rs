use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use sim_core::constants::traffic::DEFAULT_AGENT_CAPACITY;
use sim_core::road_catalog::RoadLaneType;
use sim_core::roads::{GraphLane, GraphPoint, LaneGraph};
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
    let mut simulation = TrafficSimulation::new(graph, 7, DEFAULT_AGENT_CAPACITY as usize).unwrap();
    assert_eq!(
        simulation.spawn_random(DEFAULT_AGENT_CAPACITY as usize),
        DEFAULT_AGENT_CAPACITY as usize
    );

    ALLOCATIONS.store(0, Ordering::Relaxed);
    COUNTING.store(true, Ordering::Relaxed);
    let tick_result = simulation.tick();
    COUNTING.store(false, Ordering::Relaxed);

    assert!(tick_result.is_ok());
    assert_eq!(ALLOCATIONS.load(Ordering::Relaxed), 0);
}
