import { Connection, PublicKey } from '@solana/web3.js';
import { BN } from '@coral-xyz/anchor';
import { OracleClient, OraclePriceData } from './types';
import { PythPullClient } from './pythPullClient';
import { PRICE_PRECISION, ZERO } from '../constants/numericConstants';

/**
 * power-perp fork: client for `OracleSource.PYTH_PULL_SQUARED`, the SOL² index.
 *
 * Mirrors the program's `get_pyth_pull_squared_price` (programs/drift/src/state/oracle.rs).
 * It decodes the Pyth pull PriceUpdateV2 account exactly as PythPullClient does, then squares:
 *   price      = p² / PRICE_PRECISION
 *   confidence = 2·p·c / PRICE_PRECISION
 * slot, sequenceId and hasSufficientNumberOfDataPoints pass through unchanged. Upstream's
 * PythPullClient reports the spot price as both twap and twapConfidence, so both are squared as
 * prices here. (The program's own oracle TWAP squares Pyth's EMA price.)
 */
export class PythPullSquaredClient implements OracleClient {
	private readonly pythPullClient: PythPullClient;

	public constructor(connection: Connection) {
		this.pythPullClient = new PythPullClient(connection);
	}

	public async getOraclePriceData(
		pricePublicKey: PublicKey
	): Promise<OraclePriceData> {
		return squareOraclePriceData(
			await this.pythPullClient.getOraclePriceData(pricePublicKey)
		);
	}

	public getOraclePriceDataFromBuffer(buffer: Buffer): OraclePriceData {
		return squareOraclePriceData(
			this.pythPullClient.getOraclePriceDataFromBuffer(buffer)
		);
	}
}

/** p² / PRICE_PRECISION for a price in PRICE_PRECISION (1e6). */
export function squarePrice(price: BN): BN {
	return price.mul(price).div(PRICE_PRECISION);
}

/**
 * Squares an oracle reading in PRICE_PRECISION. A non-positive price is returned unchanged,
 * as in the program, so it is still treated as invalid instead of becoming a positive index.
 */
export function squareOraclePriceData(data: OraclePriceData): OraclePriceData {
	if (data.price.lte(ZERO)) {
		return data;
	}

	return {
		...data,
		price: squarePrice(data.price),
		confidence: data.price.mul(data.confidence).muln(2).div(PRICE_PRECISION),
		twap: data.twap === undefined ? undefined : squarePrice(data.twap),
		twapConfidence:
			data.twapConfidence === undefined
				? undefined
				: squarePrice(data.twapConfidence),
	};
}
