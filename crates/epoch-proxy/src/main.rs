fn main() {
    println!(
        "EPOCH proxy binary scaffold (compensator v{}, lane {}, store Ready)",
        epoch_compensator::ENGINE_VERSION,
        epoch_compensator::core_lane_label(epoch_core::Lane::L0),
    );
    let _ = std::any::type_name::<epoch_store::EpochStore>();
}
