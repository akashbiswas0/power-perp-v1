// Expected values are hand-computed (exact math noted next to each), and the integer results were
// cross-checked with an independent reimplementation of the algorithm.

mod calculate_underlying_abs_log_return {
    use crate::math::carry::{calculate_underlying_abs_log_return, RETURN_PRECISION};

    #[test]
    fn no_move() {
        assert_eq!(
            calculate_underlying_abs_log_return(3_800_000_000, 3_800_000_000).unwrap(),
            0
        );
    }

    #[test]
    fn ten_percent_moves_both_ways() {
        // SOL +10% is SOL² +21%: ln(1.1) = 0.0953102; z + z³/3 = 0.0953086
        let up = calculate_underlying_abs_log_return(100_000_000, 121_000_000).unwrap();
        assert_eq!(up, 95_308_620_334);
        assert!(95_310_179_804 - up < RETURN_PRECISION / 100_000); // within 1e-5

        // SOL −10% is SOL² −19%: |ln(0.9)| = 0.1053605
        let down = calculate_underlying_abs_log_return(100_000_000, 81_000_000).unwrap();
        assert_eq!(down, 105_357_946_212);
        assert!(105_360_515_657 - down < RETURN_PRECISION / 100_000);

        // the same move back gives the same size of return
        assert_eq!(
            calculate_underlying_abs_log_return(121_000_000, 100_000_000).unwrap(),
            up
        );
    }

    #[test]
    fn doubling_is_within_four_percent() {
        // SOL ×2 is SOL² ×4: ln 2 = 0.693147; the series gives 0.672, 3% under: such a move is far
        // beyond the per-sample cap anyway
        let r = calculate_underlying_abs_log_return(100_000_000, 400_000_000).unwrap();
        assert_eq!(r, 672_000_000_000);
    }

    #[test]
    fn extreme_prices_dont_overflow() {
        let r = calculate_underlying_abs_log_return(1, u64::MAX).unwrap();
        assert!(r > RETURN_PRECISION && r < 2 * RETURN_PRECISION);
    }
}

mod calculate_variance_sample {
    use crate::math::carry::calculate_variance_sample;

    #[test]
    fn one_hour_half_percent_move() {
        // SOL +0.5% in an hour: ln(1.005)² · 8760 = 0.217910 a year (46.7% volatility)
        let p0 = 3_800_000_000;
        let p1 = 3_838_095_000; // 3800 · 1.005²
        assert_eq!(calculate_variance_sample(p0, p1, 3600).unwrap(), 217_905_000);
    }

    #[test]
    fn same_move_over_twice_the_time_is_half_the_variance() {
        let p0 = 3_800_000_000;
        let p1 = 3_838_095_000;
        assert_eq!(calculate_variance_sample(p0, p1, 7200).unwrap(), 108_952_500);
    }

    #[test]
    fn no_time_or_no_price_is_no_sample() {
        assert_eq!(calculate_variance_sample(3_800_000_000, 3_900_000_000, 0).unwrap(), 0);
        assert_eq!(calculate_variance_sample(3_800_000_000, 3_900_000_000, -5).unwrap(), 0);
        assert_eq!(calculate_variance_sample(0, 3_900_000_000, 3600).unwrap(), 0);
        assert_eq!(calculate_variance_sample(3_800_000_000, 0, 3600).unwrap(), 0);
    }

    #[test]
    fn one_second_extreme_move_doesnt_overflow() {
        assert!(calculate_variance_sample(1, u64::MAX, 1).is_ok());
    }
}

mod calculate_variance_decay {
    use crate::math::carry::calculate_variance_decay;
    use crate::math::constants::{VARIANCE_HALF_LIFE, VARIANCE_WEIGHT_PRECISION};

    #[test]
    fn no_time_keeps_everything() {
        assert_eq!(calculate_variance_decay(0).unwrap(), VARIANCE_WEIGHT_PRECISION);
        assert_eq!(calculate_variance_decay(-3600).unwrap(), VARIANCE_WEIGHT_PRECISION);
    }

    #[test]
    fn one_hour() {
        // 2^(−1/168) = 0.9958826237
        assert_eq!(calculate_variance_decay(3600).unwrap(), 995_882_623);
    }

    #[test]
    fn whole_half_lives() {
        assert_eq!(calculate_variance_decay(VARIANCE_HALF_LIFE).unwrap(), 500_000_000);
        // 2^(−2 − 1/168) = 0.2489706559
        assert_eq!(
            calculate_variance_decay(2 * VARIANCE_HALF_LIFE + 3600).unwrap(),
            248_970_655
        );
    }

    #[test]
    fn long_gaps_forget_the_past() {
        // 100 days: 2^(−100/7) = 0.0000500693
        assert_eq!(calculate_variance_decay(100 * 86_400).unwrap(), 50_069);
        assert_eq!(calculate_variance_decay(40 * VARIANCE_HALF_LIFE).unwrap(), 0);
        assert_eq!(calculate_variance_decay(i64::MAX).unwrap(), 0);
    }

    #[test]
    fn decreases_with_time() {
        let mut last = VARIANCE_WEIGHT_PRECISION;
        for hours in 1..=24 * 60 {
            let w = calculate_variance_decay(hours * 3600).unwrap();
            assert!(w < last, "decay must fall: {} hours", hours);
            last = w;
        }
    }
}

mod update_variance_estimate {
    use crate::math::carry::{calculate_variance_sample, update_variance_estimate};
    use crate::math::constants::VARIANCE_WEIGHT_PRECISION;

    #[test]
    fn first_sample_is_the_first_estimate() {
        // no starting value: the estimate is the sample, and its weight is 1 − 2^(−1/168)
        let (v, w) = update_variance_estimate(0, 0, 217_905_000, 3600).unwrap();
        assert_eq!(v, 217_905_000);
        assert_eq!(w, 4_117_377);
    }

    #[test]
    fn second_sample_averages_in() {
        // SOL −0.5% the next hour: 3838.095 · 0.995² = 3799.810002
        let x2 = calculate_variance_sample(3_838_095_000, 3_799_810_002, 3600).unwrap();
        assert_eq!(x2, 220_095_000);
        let (v, w) = update_variance_estimate(217_905_000, 4_117_377, x2, 3600).unwrap();
        // close to the plain average 219_000_000 (the older sample has slightly less weight)
        assert_eq!(v, 219_002_258);
        assert_eq!(w, 8_217_801);
    }

    #[test]
    fn constant_samples_hold_and_the_weight_grows_to_one() {
        let (mut v, mut w) = (0_u64, 0_u32);
        for i in 1..=8760 {
            let next = update_variance_estimate(v, w, 490_000_000, 3600).unwrap();
            v = next.0;
            w = next.1;
            assert_eq!(v, 490_000_000);
            match i {
                24 => assert_eq!(w, 94_276_339),
                168 => assert_eq!(w, 499_999_993), // one half-life: half the weight
                8760 => assert_eq!(w, 999_999_758),
                _ => {}
            }
        }
        assert!(u128::from(w) <= VARIANCE_WEIGHT_PRECISION);
    }

    #[test]
    fn one_sample_is_capped_at_twenty_sigma() {
        // estimate 0.49 (70% volatility), weight 1: a sample of 1000 counts as 400 · 0.49 = 196
        let (v, w) = update_variance_estimate(490_000_000, 1_000_000_000, 1_000_000_000_000, 3600)
            .unwrap();
        // 0.99588 · 0.49 + 0.00412 · 196 = 1.29499
        assert_eq!(v, 1_294_988_377);
        assert_eq!(w, 1_000_000_000);
    }

    #[test]
    fn first_sample_is_not_capped() {
        let (v, _) = update_variance_estimate(0, 0, 1_000_000_000_000, 3600).unwrap();
        assert_eq!(v, 1_000_000_000_000);
    }

    #[test]
    fn recovers_from_a_near_zero_start() {
        // a first hour with almost no move must not pin the estimate near 0 through the cap
        let (mut v, mut w) = update_variance_estimate(0, 0, 1_000, 3600).unwrap();
        for _ in 0..48 {
            let next = update_variance_estimate(v, w, 490_000_000, 3600).unwrap();
            v = next.0;
            w = next.1;
        }
        // the cap trims the next two samples, then lets them through: 48 hours later the estimate is
        // 5% under 0.49, and a week later 1% under
        assert_eq!(v, 464_264_843);
        for _ in 48..168 {
            let next = update_variance_estimate(v, w, 490_000_000, 3600).unwrap();
            v = next.0;
            w = next.1;
        }
        assert_eq!(v, 484_281_202);
    }

    #[test]
    fn keeper_outage_is_time_scaled() {
        // the same volatility measured over a 5-hour gap gives the same sample, not 5x
        let one_hour = calculate_variance_sample(3_800_000_000, 3_838_095_000, 3600).unwrap();
        // 5 hours at the same volatility moves √5 as far: ln(1.005)·√5, SOL² 3800 → 3885.711201
        let five_hours = calculate_variance_sample(3_800_000_000, 3_885_711_201, 5 * 3600).unwrap();
        assert_eq!(one_hour, 217_905_000);
        assert_eq!(five_hours, 217_908_504);
    }

    #[test]
    fn no_time_changes_nothing() {
        assert_eq!(
            update_variance_estimate(490_000_000, 600_000_000, 5_000_000_000, 0).unwrap(),
            (490_000_000, 600_000_000)
        );
        assert_eq!(update_variance_estimate(0, 0, 5_000_000_000, 0).unwrap(), (0, 0));
    }

    #[test]
    fn after_a_very_long_gap_the_new_sample_dominates() {
        let (v, w) = update_variance_estimate(490_000_000, 1_000_000_000, 90_000_000, 400 * 86_400)
            .unwrap();
        assert_eq!(v, 90_000_000);
        assert_eq!(w, 1_000_000_000);
    }
}

mod calculate_daily_carry {
    use crate::math::carry::{calculate_daily_carry, calculate_daily_carry_rate};
    use crate::math::constants::FUNDING_RATE_PRECISION;

    #[test]
    fn seventy_percent_volatility() {
        // 0.49 / 365 = 0.1342% a day: $5.10 a day on a $3,800 contract
        assert_eq!(calculate_daily_carry(3_800_000_000, 490_000_000).unwrap(), 5_101_369);
        assert_eq!(calculate_daily_carry(-3_800_000_000, 490_000_000).unwrap(), 5_101_369);
        assert_eq!(
            calculate_daily_carry_rate(490_000_000, FUNDING_RATE_PRECISION).unwrap(),
            1_342_465
        );
    }

    #[test]
    fn no_estimate_no_carry() {
        assert_eq!(calculate_daily_carry(3_800_000_000, 0).unwrap(), 0);
        assert_eq!(calculate_daily_carry_rate(0, FUNDING_RATE_PRECISION).unwrap(), 0);
    }
}
