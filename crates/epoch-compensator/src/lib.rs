//! Compensator and LIFO rollback execution engine (built out in Phase 2).

pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");

pub fn core_lane_label(lane: epoch_core::Lane) -> &'static str {
    lane.as_str()
}
