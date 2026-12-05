// Phase 2 smoke test. Loads the locally built SDK through the link:../sdk dependency and reads
// Pyth's live devnet SOL/USD feed with the PythPull client and the PythPullSquared client.
//
//   cd scripts && yarn smoke:sdk            (RPC_URL overrides the public devnet endpoint)
//
// Import PublicKey and BN from '@drift-labs/sdk', not from your own copies, so scripts and the
// SDK share one class instance.
import { Connection } from '@solana/web3.js';
import {
	BN,
	DRIFT_PROGRAM_ID,
	OracleSource,
	PRICE_PRECISION,
	PublicKey,
	PythPullClient,
	getOracleClient,
} from '@drift-labs/sdk';

const SOL_USD_FEED = new PublicKey(
	'7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE'
); // Pyth sponsored feed, shard 0
const PYTH_RECEIVER = 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ';
const RPC_URL = process.env.RPC_URL ?? 'https://api.devnet.solana.com';

const usd = (x: BN) =>
	`${x.div(PRICE_PRECISION).toString()}.${x
		.mod(PRICE_PRECISION)
		.toString()
		.padStart(6, '0')}`;

async function main() {
	const connection = new Connection(RPC_URL, 'confirmed');
	const [info, slot] = await Promise.all([
		connection.getAccountInfo(SOL_USD_FEED),
		connection.getSlot(),
	]);
	if (!info) throw new Error(`feed ${SOL_USD_FEED.toBase58()} not found`);

	const sol = new PythPullClient(connection).getOraclePriceDataFromBuffer(
		info.data
	);
	// resolve the client the way DriftClient does: through the factory
	const solSquared = getOracleClient(
		OracleSource.PYTH_PULL_SQUARED,
		connection,
		undefined
	).getOraclePriceDataFromBuffer(info.data);

	const expected = sol.price.mul(sol.price).div(PRICE_PRECISION);
	const ok = solSquared.price.eq(expected);

	console.log(`SDK program id : ${DRIFT_PROGRAM_ID}`);
	console.log(
		`feed owner     : ${info.owner.toBase58()} ${
			info.owner.toBase58() === PYTH_RECEIVER
				? '(Pyth receiver)'
				: '(unexpected!)'
		}`
	);
	console.log(`SOL            : $${usd(sol.price)}  ± $${usd(sol.confidence)}`);
	console.log(
		`SOL² index     : $${usd(solSquared.price)}  ± $${usd(
			solSquared.confidence
		)}`
	);
	console.log(
		`posted slot    : ${solSquared.slot.toString()} (age ${
			slot - solSquared.slot.toNumber()
		} slots)`
	);
	console.log(`SOL² == SOL²/1e6 from the pull client: ${ok}`);
	if (!ok) process.exit(1);
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
