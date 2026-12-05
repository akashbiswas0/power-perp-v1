use solana_program::pubkey::Pubkey;
use std::str::FromStr;

use crate::create_account_info;
use crate::math::constants::{AMM_RESERVE_PRECISION, PRICE_PRECISION_I64, PRICE_PRECISION_U64};
use crate::state::oracle::{get_oracle_price, HistoricalOracleData, OraclePriceData, OracleSource};
use crate::state::oracle_map::OracleMap;
use crate::state::perp_market::{PerpMarket, AMM};
use crate::state::state::State;
use crate::test_utils::*;

#[test]
fn pyth_1k() {
    let mut oracle_price = get_hardcoded_pyth_price(8394, 10);
    let oracle_price_key =
        Pubkey::from_str("8ihFLu5FimgTQ1Unh4dVyEHUGodJ5gJQCrQf4KUVB9bN").unwrap();
    let pyth_program = crate::ids::pyth_program::id();
    create_account_info!(
        oracle_price,
        &oracle_price_key,
        &pyth_program,
        oracle_account_info
    );

    let oracle_price_data =
        get_oracle_price(&OracleSource::Pyth1K, &oracle_account_info, 0).unwrap();
    assert_eq!(oracle_price_data.price, 839);

    let amm = AMM {
        oracle_source: OracleSource::Pyth1K,
        ..AMM::default()
    };

    let twap = amm.get_oracle_twap(&oracle_account_info, 0).unwrap();
    assert_eq!(twap, Some(839));
}

#[test]
fn pyth_1m() {
    let mut oracle_price = get_hardcoded_pyth_price(8394, 10);
    let oracle_price_key =
        Pubkey::from_str("8ihFLu5FimgTQ1Unh4dVyEHUGodJ5gJQCrQf4KUVB9bN").unwrap();
    let pyth_program = crate::ids::pyth_program::id();
    create_account_info!(
        oracle_price,
        &oracle_price_key,
        &pyth_program,
        oracle_account_info
    );

    let oracle_price_data =
        get_oracle_price(&OracleSource::Pyth1M, &oracle_account_info, 0).unwrap();
    assert_eq!(oracle_price_data.price, 839400);

    let amm = AMM {
        oracle_source: OracleSource::Pyth1M,
        ..AMM::default()
    };

    let twap = amm.get_oracle_twap(&oracle_account_info, 0).unwrap();
    assert_eq!(twap, Some(839400));
}

#[test]
fn pyth_pull_1m() {
    let oracle_price_key =
        Pubkey::from_str("DBE3N8uNjhKPRHfANdwGvCZghWXyLPdqdSbEW2XFwBiX").unwrap();
    let oracle_market_str = String::from("IvEjY51+9M206svkAq6RZcKrffzb5QRNJ/KEEG+IqQv93vpfv/YMoAFysCEhfKP+aJIqGar5kBCcudhOmtAEtNICWtb1KTFEGbZFBQAAAAAABQIAAAAAAAD2////xXhYZgAAAADFeFhmAAAAAJMfBQAAAAAAnwEAAAAAAAAFMwYQAAAAAAA=");
    let mut decoded_bytes = base64::decode(oracle_market_str).unwrap();
    let oracle_market_bytes = decoded_bytes.as_mut_slice();
    let mut lamports = 0;
    let pyth_program = crate::ids::drift_oracle_receiver_program::id();
    let bonk_market_account_info = create_account_info(
        &oracle_price_key,
        true,
        &mut lamports,
        oracle_market_bytes,
        &pyth_program,
    );

    let oracle_price_data = get_oracle_price(
        &OracleSource::Pyth1MPull,
        &bonk_market_account_info,
        234919073,
    )
    .unwrap();
    assert_eq!(oracle_price_data.price, 34552600);

    let amm = AMM {
        oracle_source: OracleSource::Pyth1MPull,
        ..AMM::default()
    };

    let twap = amm.get_oracle_twap(&bonk_market_account_info, 0).unwrap();
    assert_eq!(twap, Some(33576300));
}

#[test]
fn switchboard_on_demand() {
    let oracle_price_key =
        Pubkey::from_str("8an9aE6j4STjv1cNXaE7SJfqmfjgLUHpBKURjqcAQJbQ").unwrap();
    let oracle_market_str = String::from("xBtsxArX2ygF5+9rNGznB5bCcRKtQrkPSKnB7SpgtyeGQM7FuE2KVlisPRQAAAAAAAAAAAAAAAA+UHpSRCo0IwwAAAAAAAAAJitDZKZoh6XepseJBXWe/lcspgoK5FkXhG/BewUorG5CqUEUAAAAAFqpQRQAAAAA8PzgMB6TfkcMAAAAAAAAAGjiSUNueeTftplz+u/z8VQ2hRIbsVfG2ikc8Oxa1OVTolooFAAAAAAAAAAAAAAAAEizjuOw8yicCgAAAAAAAAABXj3Y9l4yGBRFXaCetMwT6HpzMpca+kYR/MYh+j8EUB1uPhQAAAAAOG4+FAAAAAACiEe0ZUszUgwAAAAAAAAAkDfiD4Gn+CTbOnE8xYjATeEDBfMWFNY57v1LuujRnGZYrD0UAAAAAAAAAAAAAAAABl3I+mq45SMMAAAAAAAAACVOW/5bK8Btqmx4Vk6zcPIfXO8zAoD0jYfZl8sUISFEaSpxEwAAAAAAAAAAAAAAAMzgbc5nVjCoBwAAAAAAAABQtwZpTNT6DaYcbKn3fERJYIW+SUeHf96zTfeNM0KsnRRGqhMAAAAAAAAAAAAAAABIfPmsmN/hXwgAAAAAAAAAYJg3LYKk7K7VBmaP3CqKdDehOJ9w2BAdGN2ihbblBMLwyyEUAAAAAAAAAAAAAAAAxs9IiXhjQCcJAAAAAAAAACH5pdGZv3Zl4YGR/RkbyiM972/Y6TkFDRSOugqBX8R3pdatEwAAAAAAAAAAAAAAAATJSrig8pADCAAAAAAAAAB7gyHaEgJTUWoB03O2WP2y5wG0BQyy4DIW4QIX0Zm/LBCDrRMAAAAAAAAAAAAAAAD0QtXQ8ppmUwgAAAAAAAAAXKbf3SvboSeQoR1Uax14h2bo3XRZT6YDzVR04CCKI9OiWigUAAAAAAAAAAAAAAAAvDV3NgOBNZwKAAAAAAAAAOZ7GqcB2Y++LyL1s5nlJ5BPWiBqGufX9otlggY7+arpHW4+FAAAAAA4bj4UAAAAACId0nIlrSxSDAAAAAAAAACDlY3q65NTi3f76VZvIIwy9dPg2O22YgY8biVvXVbmRkKpQRQAAAAAWqlBFAAAAADw/OAwHpN+RwwAAAAAAAAA3MJlNs10pau942MW3ICzf2juvzF0+hdValrRUBcb0DpCqUEUAAAAAFqpQRQAAAAAgKcI0J26VkkMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWnepBOelBHznzx//7xQtA1OAt1Bx+exaGnlnqRII0HyUd7+1/xAShZ8zbPmHJWgOdwW6Kr7OFxiM+yjKZspbC8qNXh/AbUSNWMVBd3cJsl737xFECAru4/NmPaW4F85v6y5GYAAAAAAAAAAAAAAAAAlDV3AAAAAAEAAABkU09MAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFwNLEDVnAAAAAGeRaxMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADw/OAwHpN+RwwAAAAAAAAAEB9A716T3gAAAAAAAAAAAHTgmBCe9RtIDAAAAAAAAACQqieffyfYAQAAAAAAAAAA8PzgMB6TfkcMAAAAAAAAAICnCNCdulZJDAAAAAAAAAADDAAAAAAAAEKpQRQAAAAAQqlBFAAAAABCqUEUAAAAAJYAAAAAAAAAAAAAAAAAAABeHL43OGkgQ0jZpxMAAAAAuwZVOgV4IEP526cTAAAAAEBf4jv4GhxDij6qEwAAAABEt508DB4cQ5E+qhMAAAAARLedPAweHEOVPqoTAAAAAES3nTwMHhxDlj6qEwAAAABEt508DB4cQ5c+qhMAAAAA59KoPCNPG0MhQaoTAAAAADV9tzxZTRtDKUGqEwAAAAA2gsE8Ok4bQytBqhMAAAAAnJVNPGOFGkMHRqoTAAAAAJO/ozyxhBpDD0aqEwAAAACTv6M8sYQaQxBGqhMAAAAAk7+jPLGEGkMRRqoTAAAAAJO/ozyxhBpDEkaqEwAAAADKBrY8jnsaQxdGqhMAAAAA/9jKOLjfGENOV6sTAAAAAG5u7Tyn1hhDqVerEwAAAADm3FA7QJQZQxCDrRMAAAAAAAAAALfUE0Ol1q0TAAAAAAAAAABc2ShD8MshFAAAAACJzNU8PulfQ1isPRQAAAAAATRmOmlIY0Mdbj4UAAAAAF9OgD2UjmJDQqlBFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==");

    let mut decoded_bytes = base64::decode(oracle_market_str).unwrap();
    let oracle_market_bytes = decoded_bytes.as_mut_slice();
    let mut lamports = 0;
    let sb_program = crate::ids::switchboard_on_demand::id();
    let dsol_oracle_info = create_account_info(
        &oracle_price_key,
        true,
        &mut lamports,
        oracle_market_bytes,
        &sb_program,
    );

    let oracle_price_data = get_oracle_price(
        &OracleSource::SwitchboardOnDemand,
        &dsol_oracle_info,
        339848045,
    )
    .unwrap();
    assert_eq!(oracle_price_data.price, 226556945);

    let amm = AMM {
        oracle_source: OracleSource::SwitchboardOnDemand,
        ..AMM::default()
    };

    let twap = amm.get_oracle_twap(&dsol_oracle_info, 0).unwrap();
    assert_eq!(twap, Some(226556945));
}

#[test]
fn oracle_map_diff_oracle_source() {
    let oracle_price_key =
        Pubkey::from_str("DBE3N8uNjhKPRHfANdwGvCZghWXyLPdqdSbEW2XFwBiX").unwrap();
    let oracle_market_str = String::from("IvEjY51+9M206svkAq6RZcKrffzb5QRNJ/KEEG+IqQv93vpfv/YMoAFysCEhfKP+aJIqGar5kBCcudhOmtAEtNICWtb1KTFEGbZFBQAAAAAABQIAAAAAAAD2////xXhYZgAAAADFeFhmAAAAAJMfBQAAAAAAnwEAAAAAAAAFMwYQAAAAAAA=");
    let mut decoded_bytes = base64::decode(oracle_market_str).unwrap();
    let oracle_market_bytes = decoded_bytes.as_mut_slice();
    let mut lamports = 0;
    let pyth_program = crate::ids::drift_oracle_receiver_program::id();
    let bonk_market_account_info = create_account_info(
        &oracle_price_key,
        true,
        &mut lamports,
        oracle_market_bytes,
        &pyth_program,
    );

    let mut oracle_map = OracleMap::load_one(&bonk_market_account_info, 0, None).unwrap();

    let oracle_price_data = oracle_map
        .get_price_data(&(oracle_price_key, OracleSource::Pyth1MPull))
        .unwrap();
    assert_eq!(oracle_price_data.price, 34552600);

    let oracle_price_data = oracle_map
        .get_price_data(&(oracle_price_key, OracleSource::PythPull))
        .unwrap();
    assert_eq!(oracle_price_data.price, 34);
}

#[test]
fn use_mm_oracle() {
    let slot = 303030303;
    let mut oracle_price_data = OraclePriceData {
        price: 130 * PRICE_PRECISION_I64 + 873,
        confidence: PRICE_PRECISION_U64 / 10,
        delay: 1,
        has_sufficient_number_of_data_points: true,
        sequence_id: Some(1756262481),
    };
    let mut market = PerpMarket {
        market_index: 0,
        amm: AMM {
            base_asset_reserve: 512295081967,
            quote_asset_reserve: 488 * AMM_RESERVE_PRECISION,
            sqrt_k: 500 * AMM_RESERVE_PRECISION,
            peg_multiplier: 22_100_000_000,
            base_asset_amount_with_amm: (12295081967_i128),
            max_spread: 1000,
            mm_oracle_price: 130 * PRICE_PRECISION_I64 + 973,
            mm_oracle_slot: slot,
            mm_oracle_sequence_id: 1756262481,
            historical_oracle_data: HistoricalOracleData::default_with_current_oracle(
                oracle_price_data,
            ),
            // assume someone else has other half same entry,
            ..AMM::default()
        },
        margin_ratio_initial: 1000,
        margin_ratio_maintenance: 500,
        imf_factor: 1000, // 1_000/1_000_000 = .001
        unrealized_pnl_initial_asset_weight: 100,
        unrealized_pnl_maintenance_asset_weight: 100,
        ..PerpMarket::default()
    };
    let state = State::default();

    let mm_oracle_price_data = market
        .get_mm_oracle_price_data(oracle_price_data, slot, &state.oracle_guard_rails.validity)
        .unwrap();

    // Use the MM oracle when it's recent and it's valid to use
    assert_eq!(
        mm_oracle_price_data.get_price(),
        mm_oracle_price_data.mm_oracle_price
    );
    assert_eq!(
        mm_oracle_price_data.get_delay(),
        mm_oracle_price_data.mm_oracle_delay
    );

    // Update the MM oracle slot to be equal but the sequence number to be behind, should use exchange oracle
    market.amm.mm_oracle_sequence_id = 1756262481 - 10;
    let mm_oracle_price_data = market
        .get_mm_oracle_price_data(oracle_price_data, slot, &state.oracle_guard_rails.validity)
        .unwrap();
    assert_eq!(mm_oracle_price_data.get_price(), oracle_price_data.price);
    assert_eq!(mm_oracle_price_data.get_delay(), oracle_price_data.delay,);

    // Update oracle price data to have no sequence id, fall back to using slot comparison
    oracle_price_data.sequence_id = None;

    // With no sequence id and delayed mm oracle slot, should fall back to using oracle price data
    market.amm.mm_oracle_slot = slot - 5;
    let mm_oracle_price_data = market
        .get_mm_oracle_price_data(oracle_price_data, slot, &state.oracle_guard_rails.validity)
        .unwrap();
    assert_eq!(mm_oracle_price_data.get_price(), oracle_price_data.price);
    assert_eq!(mm_oracle_price_data.get_delay(), oracle_price_data.delay,);

    // With no sequence id and up to date mm oracle slot, should use mm oracle
    market.amm.mm_oracle_slot = slot;
    let mm_oracle_price_data = market
        .get_mm_oracle_price_data(oracle_price_data, slot, &state.oracle_guard_rails.validity)
        .unwrap();
    assert_eq!(
        mm_oracle_price_data.get_price(),
        mm_oracle_price_data.mm_oracle_price
    );
    assert_eq!(
        mm_oracle_price_data.get_delay(),
        mm_oracle_price_data.mm_oracle_delay
    );

    // With really off sequence id and up to date mm oracle slot, should fall back to slot comparison
    market.amm.mm_oracle_sequence_id = 1756262481000; // wrong resolution
    market.amm.mm_oracle_slot = slot - 5;
    let mm_oracle_price_data = market
        .get_mm_oracle_price_data(oracle_price_data, slot, &state.oracle_guard_rails.validity)
        .unwrap();
    assert_eq!(mm_oracle_price_data.get_price(), oracle_price_data.price);
    assert_eq!(mm_oracle_price_data.get_delay(), oracle_price_data.delay);
}

#[test]
fn mm_oracle_confidence() {
    let slot = 303030303;
    let oracle_price_data = OraclePriceData {
        price: 130 * PRICE_PRECISION_I64 + 873,
        confidence: PRICE_PRECISION_U64 / 10,
        delay: 1,
        has_sufficient_number_of_data_points: true,
        sequence_id: Some(0),
    };
    let market = PerpMarket {
        market_index: 0,
        amm: AMM {
            base_asset_reserve: 512295081967,
            quote_asset_reserve: 488 * AMM_RESERVE_PRECISION,
            sqrt_k: 500 * AMM_RESERVE_PRECISION,
            peg_multiplier: 22_100_000_000,
            base_asset_amount_with_amm: (12295081967_i128),
            max_spread: 1000,
            mm_oracle_price: 130 * PRICE_PRECISION_I64 + 999,
            mm_oracle_slot: slot,
            mm_oracle_sequence_id: 1,
            historical_oracle_data: HistoricalOracleData::default_with_current_oracle(
                oracle_price_data,
            ),
            // assume someone else has other half same entry,
            ..AMM::default()
        },
        margin_ratio_initial: 1000,
        margin_ratio_maintenance: 500,
        imf_factor: 1000, // 1_000/1_000_000 = .001
        unrealized_pnl_initial_asset_weight: 100,
        unrealized_pnl_maintenance_asset_weight: 100,
        ..PerpMarket::default()
    };
    let state = State::default();

    let mm_oracle_price_data = market
        .get_mm_oracle_price_data(oracle_price_data, slot, &state.oracle_guard_rails.validity)
        .unwrap();

    let expected_confidence = oracle_price_data.confidence
        + (mm_oracle_price_data._get_mm_oracle_price()
            - mm_oracle_price_data.get_exchange_oracle_price_data().price)
            .abs() as u64;

    let confidence = mm_oracle_price_data.get_confidence();
    assert_eq!(confidence, expected_confidence);
}

/// power-perp fork: OracleSource::PythPullSquared and the Pyth receiver owner allow-list.
mod pyth_pull_squared {
    use std::convert::TryFrom;
    use std::str::FromStr;

    use anchor_lang::{AccountSerialize, AnchorSerialize};
    use pyth_solana_receiver_sdk::price_update::{
        PriceFeedMessage, PriceUpdateV2, VerificationLevel,
    };
    use solana_program::pubkey::Pubkey;

    use crate::error::ErrorCode;
    use crate::math::constants::PRICE_PRECISION_I64;
    use crate::math::oracle::{
        is_oracle_valid_for_action, oracle_validity, DriftAction, LogMode, OracleValidity,
    };
    use crate::state::oracle::{
        get_oracle_price, square_oracle_price_data, square_price, OraclePriceData, OracleSource,
    };
    use crate::state::oracle_map::OracleMap;
    use crate::state::perp_market::AMM;
    use crate::state::state::OracleGuardRails;
    use crate::state::user::MarketType;
    use crate::test_utils::create_account_info;

    /// Pyth's sponsored SOL/USD feed on devnet (7UVimffx…, shard 0), snapshotted 2026-12-05.
    /// Owned by Pyth's receiver (rec5EKMG…). Raw fields (expo -8): price 5_633_743_439,
    /// conf 4_256_561, ema 5_603_441_800, posted_slot 529_860_126. The expected values below
    /// were computed from these fields outside the program.
    const DEVNET_SOL_USD: &str = "IvEjY51+9M1gMUcENA3t3zcf1CRyFI8kjp0abRpesqw6zYt/1dayQwHvDYtv2izrpB2hXUCV0do5Kg0vjtDGx7wPTPrIwoC1bU8azE8BAAAAMfNAAAAAAAD4////2HAUawAAAADXcBRrAAAAAIi8/U0BAAAArlshAAAAAAAeBpUfAAAAAAA=";
    const DEVNET_SOL_USD_POSTED_SLOT: u64 = 529_860_126;

    /// A price in PRICE_PRECISION (1e6) as a Pyth expo -8 integer.
    fn e8(price_1e6: i64) -> i64 {
        price_1e6 * 100
    }

    /// PriceUpdateV2 account bytes as written by a Pyth receiver (expo -8, fully verified).
    fn price_update(price: i64, conf: i64, ema_price: i64, posted_slot: u64) -> Vec<u8> {
        let update = PriceUpdateV2 {
            write_authority: Pubkey::default(),
            verification_level: VerificationLevel::Full,
            price_message: PriceFeedMessage {
                feed_id: [7; 32],
                price,
                conf: conf as u64,
                exponent: -8,
                publish_time: 1_700_000_000,
                prev_publish_time: 1_699_999_999,
                ema_price,
                ema_conf: conf as u64,
            },
            posted_slot,
        };
        let mut data = Vec::with_capacity(PriceUpdateV2::LEN);
        update.try_serialize(&mut data).unwrap();
        data
    }

    /// Reads one account as both PythPull and PythPullSquared at `slot`.
    fn read_both(bytes: &mut [u8], slot: u64) -> (OraclePriceData, OraclePriceData) {
        let key = Pubkey::new_unique();
        let owner = crate::ids::pyth_receiver_program::id();
        let mut lamports = 0;
        let info = create_account_info(&key, false, &mut lamports, bytes, &owner);
        (
            get_oracle_price(&OracleSource::PythPull, &info, slot).unwrap(),
            get_oracle_price(&OracleSource::PythPullSquared, &info, slot).unwrap(),
        )
    }

    fn validity(data: &OraclePriceData, source: OracleSource) -> OracleValidity {
        let amm = AMM::default(); // oracle_slot_delay_override -1, low-risk override 0
        oracle_validity(
            MarketType::Perp,
            0,
            data.price, // twap = price, so "too volatile" never triggers here
            data,
            &OracleGuardRails::default().validity,
            1,
            &source,
            LogMode::None,
            amm.oracle_slot_delay_override,
            amm.oracle_low_risk_slot_delay_override,
        )
        .unwrap()
    }

    #[test]
    fn sol_100_squares_to_10_000() {
        // SOL $100.000000 with conf $0.05
        let mut bytes = price_update(e8(100_000_000), e8(50_000), e8(100_000_000), 10);
        let (base, sq) = read_both(&mut bytes, 10);
        assert_eq!(base.price, 100_000_000);
        assert_eq!(base.confidence, 50_000);
        assert_eq!(sq.price, 10_000_000_000); // $10,000.000000
        assert_eq!(sq.confidence, 10_000_000); // $10.000000 = 2 * 100 * 0.05
    }

    #[test]
    fn sol_72_5_squares_to_5256_25() {
        let mut bytes = price_update(e8(72_500_000), 0, e8(72_500_000), 10);
        let (base, sq) = read_both(&mut bytes, 10);
        assert_eq!(base.price, 72_500_000);
        assert_eq!(sq.price, 5_256_250_000); // $5,256.250000
    }

    #[test]
    fn sol_10_000_does_not_overflow() {
        let mut bytes = price_update(e8(10_000_000_000), e8(1_000_000), e8(10_000_000_000), 10);
        let (base, sq) = read_both(&mut bytes, 10);
        assert_eq!(base.price, 10_000_000_000);
        assert_eq!(sq.price, 100_000_000_000_000); // $100,000,000.000000
        assert_eq!(sq.confidence, 20_000_000_000); // 2 * $10,000 * $1

        // The squared index only overflows i64 above ~$3.04M per SOL. Then it errors, never wraps.
        assert!(square_price(3_000_000 * PRICE_PRECISION_I64).is_ok());
        assert_eq!(
            square_price(3_100_000 * PRICE_PRECISION_I64),
            Err(ErrorCode::CastingFailure)
        );
    }

    #[test]
    fn staleness_matches_pyth_pull() {
        let posted_slot = 1_000;
        // default guard rails: stale for AMM after 10 slots, for margin after 120
        let cases = [
            (0, OracleValidity::Valid),
            (
                5,
                OracleValidity::StaleForAMM {
                    immediate: true,
                    low_risk: false,
                },
            ),
            (
                11,
                OracleValidity::StaleForAMM {
                    immediate: true,
                    low_risk: true,
                },
            ),
            (121, OracleValidity::StaleForMargin),
        ];

        for &(delay, expected) in cases.iter() {
            let mut bytes = price_update(e8(56_337_434), e8(42_565), e8(56_034_418), posted_slot);
            let (base, sq) = read_both(&mut bytes, posted_slot + delay);

            assert_eq!(base.delay, delay as i64);
            assert_eq!(sq.delay, base.delay);
            assert_eq!(sq.sequence_id, base.sequence_id);
            assert_eq!(
                sq.has_sufficient_number_of_data_points,
                base.has_sufficient_number_of_data_points
            );

            let v_base = validity(&base, OracleSource::PythPull);
            let v_sq = validity(&sq, OracleSource::PythPullSquared);
            assert_eq!(v_base, expected, "PythPull at delay {}", delay);
            assert_eq!(
                v_sq, v_base,
                "PythPullSquared vs PythPull at delay {}",
                delay
            );

            for action in [
                DriftAction::FillOrderAmmImmediate,
                DriftAction::FillOrderAmmLowRisk,
                DriftAction::UpdateFunding,
                DriftAction::MarginCalc,
            ]
            .iter()
            {
                assert_eq!(
                    is_oracle_valid_for_action(v_sq, Some(*action)).unwrap(),
                    is_oracle_valid_for_action(v_base, Some(*action)).unwrap(),
                    "{:?} at delay {}",
                    action,
                    delay
                );
            }
        }
    }

    #[test]
    fn non_positive_price_is_not_squared_into_a_valid_index() {
        // Squaring -5 would give a positive index. The price must pass through unchanged so
        // oracle validity rejects it exactly as it rejects the PythPull price.
        for &price in [-5_i64, 0].iter() {
            let base = OraclePriceData {
                price,
                confidence: 1,
                delay: 0,
                has_sufficient_number_of_data_points: true,
                sequence_id: None,
            };
            let sq = square_oracle_price_data(base).unwrap();
            assert_eq!(sq.price, price);
            assert_eq!(sq.confidence, base.confidence);
        }
    }

    #[test]
    fn twap_is_squared_ema() {
        let mut bytes = price_update(e8(100_000_000), 0, e8(90_000_000), 10);
        let key = Pubkey::new_unique();
        let owner = crate::ids::pyth_receiver_program::id();
        let mut lamports = 0;
        let info = create_account_info(&key, false, &mut lamports, &mut bytes, &owner);
        let amm = AMM {
            oracle_source: OracleSource::PythPullSquared,
            ..AMM::default()
        };
        assert_eq!(amm.get_oracle_twap(&info, 10).unwrap(), Some(8_100_000_000));
        // $90² = $8,100
    }

    #[test]
    fn devnet_sol_usd_feed_owned_by_pyth_receiver_loads() {
        let key = Pubkey::from_str("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE").unwrap();
        let slot = DEVNET_SOL_USD_POSTED_SLOT + 2;
        let mut bytes = base64::decode(DEVNET_SOL_USD).unwrap();
        let owner = crate::ids::pyth_receiver_program::id();
        let mut lamports = 0;
        let info = create_account_info(&key, false, &mut lamports, &mut bytes, &owner);

        // Upstream only loads oracles owned by Drift's receiver. The power-perp allow-list entry
        // lets Pyth's own receiver through.
        let mut oracle_map = OracleMap::load_one(&info, slot, None).unwrap();
        let base = *oracle_map
            .get_price_data(&(key, OracleSource::PythPull))
            .unwrap();
        let sq = *oracle_map
            .get_price_data(&(key, OracleSource::PythPullSquared))
            .unwrap();

        assert_eq!(base.price, 56_337_434); // $56.337434
        assert_eq!(base.confidence, 42_565);
        assert_eq!(sq.price, 3_173_906_469); // $3,173.906469
        assert_eq!(sq.confidence, 4_796_005);
        assert_eq!(base.delay, 2);
        assert_eq!(sq.delay, base.delay);

        let amm = AMM {
            oracle_source: OracleSource::PythPullSquared,
            ..AMM::default()
        };
        assert_eq!(
            amm.get_oracle_twap(&info, slot).unwrap(),
            Some(3_139_856_000)
        );
    }

    #[test]
    fn unknown_owner_is_still_rejected() {
        let mut bytes = base64::decode(DEVNET_SOL_USD).unwrap();
        let key = Pubkey::new_unique();
        let owner = Pubkey::new_unique();
        let mut lamports = 0;
        let info = create_account_info(&key, false, &mut lamports, &mut bytes, &owner);
        assert!(OracleMap::load_one(&info, 0, None).is_err());
    }

    #[test]
    fn variant_is_appended_with_tag_16() {
        // Existing tags are unchanged, so stored PerpMarket/SpotMarket oracle_source bytes keep their meaning.
        assert_eq!(OracleSource::PythPull.try_to_vec().unwrap(), vec![7]);
        assert_eq!(
            OracleSource::PythLazerStableCoin.try_to_vec().unwrap(),
            vec![15]
        );
        assert_eq!(
            OracleSource::PythPullSquared.try_to_vec().unwrap(),
            vec![16]
        );
        assert_eq!(
            OracleSource::try_from(16_u8).unwrap(),
            OracleSource::PythPullSquared
        );
        assert_eq!(u8::from(OracleSource::PythPullSquared), 16);
        assert!(OracleSource::try_from(17_u8).is_err());
    }
}
