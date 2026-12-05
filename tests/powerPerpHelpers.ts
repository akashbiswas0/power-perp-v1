// power-perp fork: bankrun helpers for a mock Pyth *pull* oracle.
//
// Drift's test helpers only mock the legacy Pyth program. These helpers write a PriceUpdateV2
// account directly into the bankrun bank, owned by Pyth's own receiver program. That's the
// same owner as Pyth's sponsored price feeds on devnet, which the fork allows in OracleMap.
import { BN, BorshAccountsCoder, Idl } from '@coral-xyz/anchor';
import {
	Keypair,
	LAMPORTS_PER_SOL,
	PublicKey,
	SystemProgram,
	Transaction,
} from '@solana/web3.js';
import pythSolanaReceiverIdl from '../sdk/src/idl/pyth_solana_receiver.json';
import { BankrunContextWrapper } from '../sdk/src/bankrun/bankrunConnection';

export const PYTH_RECEIVER_PROGRAM_ID = new PublicKey(
	'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ'
);

const PRICE_UPDATE_V2_LEN = 134; // size of real receiver-allocated accounts
const EXPONENT = -8; // what Pyth uses for SOL/USD
const coder = new BorshAccountsCoder(pythSolanaReceiverIdl as Idl);

const toPythInt = (usd: number) => new BN(Math.round(usd * 10 ** -EXPONENT));

/**
 * Write (or overwrite) a PriceUpdateV2 account with `priceUsd`, posted at the *current*
 * bankrun slot.
 *
 * Bankrun advances one slot after every transaction, and Drift only fills against the AMM
 * immediately when the oracle was posted in the same slot (oracle_slot_delay_override = -1).
 * So call this right before each trade, as a devnet client would post a fresh Pyth update
 * in the same transaction.
 *
 * Only the data is overwritten; the account's lamports are kept. Changing lamports with
 * setAccount breaks bankrun's capitalization check on the next slot warp
 * ("calculate_accounts_hash_with_verify mismatch").
 */
export async function setPythPullPrice(
	context: BankrunContextWrapper,
	address: PublicKey,
	priceUsd: number,
	confUsd = priceUsd * 0.0005,
	emaPriceUsd = priceUsd
): Promise<void> {
	const slot = await context.connection.getSlot();
	// the bank's clock, not connection.getTime(), which is cached and lags after moveTimeForward
	const now = Number(
		(await context.context.banksClient.getClock()).unixTimestamp
	);
	const encoded = await coder.encode('priceUpdateV2', {
		writeAuthority: PublicKey.default,
		verificationLevel: { full: {} },
		priceMessage: {
			feedId: Array(32).fill(7),
			price: toPythInt(priceUsd),
			conf: toPythInt(confUsd),
			exponent: EXPONENT,
			publishTime: new BN(now),
			prevPublishTime: new BN(now - 1),
			emaPrice: toPythInt(emaPriceUsd),
			emaConf: toPythInt(confUsd),
		},
		postedSlot: new BN(slot.toString()),
	});
	const data = Buffer.alloc(PRICE_UPDATE_V2_LEN);
	encoded.copy(data);

	const existing = await context.connection.getAccountInfo(address);
	if (!existing) {
		throw new Error(
			`${address.toBase58()} not found: create it with mockPythPullOracle`
		);
	}
	context.context.setAccount(address, {
		executable: false,
		owner: PYTH_RECEIVER_PROGRAM_ID,
		lamports: existing.lamports,
		data,
	});
}

/**
 * Create a mock Pyth pull price account owned by Pyth's receiver. The account is created by a
 * real System Program transaction funded by the payer, so lamports are accounted for.
 */
export async function mockPythPullOracle(
	context: BankrunContextWrapper,
	priceUsd: number,
	confUsd?: number
): Promise<PublicKey> {
	const account = Keypair.generate();
	const tx = new Transaction().add(
		SystemProgram.createAccount({
			fromPubkey: context.context.payer.publicKey,
			newAccountPubkey: account.publicKey,
			lamports: LAMPORTS_PER_SOL / 100, // rent-exempt for 134 bytes
			space: PRICE_UPDATE_V2_LEN,
			programId: PYTH_RECEIVER_PROGRAM_ID,
		})
	);
	await context.sendTransaction(tx, [account]);
	await setPythPullPrice(context, account.publicKey, priceUsd, confUsd);
	return account.publicKey;
}
