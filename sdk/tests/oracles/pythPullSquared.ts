import { expect } from 'chai';
import { BN, BorshCoder, Idl } from '@coral-xyz/anchor';
import { Connection, PublicKey } from '@solana/web3.js';
import { PythPullClient } from '../../src/oracles/pythPullClient';
import {
	PythPullSquaredClient,
	squareOraclePriceData,
	squarePrice,
} from '../../src/oracles/pythPullSquaredClient';
import { getOracleClient } from '../../src/factory/oracleClient';
import {
	getOracleId,
	getOracleSourceFromNum,
	getOracleSourceNum,
} from '../../src/oracles/oracleId';
import { OracleSource, OracleSourceNum } from '../../src/types';
import driftIDL from '../../src/idl/drift.json';

// power-perp fork. Uses the same fixture and expected values as the program's Rust test
// programs/drift/src/state/oracle/tests.rs::pyth_pull_squared::devnet_sol_usd_feed_owned_by_pyth_receiver_loads
// Pyth's sponsored SOL/USD feed on devnet (7UVimffx…), owned by Pyth's receiver, snapshotted 2026-12-05.
const DEVNET_SOL_USD =
	'IvEjY51+9M1gMUcENA3t3zcf1CRyFI8kjp0abRpesqw6zYt/1dayQwHvDYtv2izrpB2hXUCV0do5Kg0vjtDGx7wPTPrIwoC1bU8azE8BAAAAMfNAAAAAAAD4////2HAUawAAAADXcBRrAAAAAIi8/U0BAAAArlshAAAAAAAeBpUfAAAAAAA=';

// The clients only decode buffers in these tests. A Connection makes no RPC call on construction.
const connection = new Connection('http://127.0.0.1:8899');

const oracleData = (price: string, confidence: string) => ({
	price: new BN(price),
	confidence: new BN(confidence),
	slot: new BN(1),
	hasSufficientNumberOfDataPoints: true,
});

describe('PythPullSquared oracle (power-perp)', () => {
	it('squares the devnet SOL/USD pull price exactly like the program', () => {
		const buffer = Buffer.from(DEVNET_SOL_USD, 'base64');
		const base = new PythPullClient(connection).getOraclePriceDataFromBuffer(
			buffer
		);
		const squared = new PythPullSquaredClient(
			connection
		).getOraclePriceDataFromBuffer(buffer);

		expect(base.price.toString()).to.equal('56337434'); // $56.337434
		expect(base.confidence.toString()).to.equal('42565');
		expect(squared.price.toString()).to.equal('3173906469'); // $3,173.906469
		expect(squared.confidence.toString()).to.equal('4796005');
		expect(squared.slot.toString()).to.equal('529860126');
		expect(squared.slot.toString()).to.equal(base.slot.toString());
		expect(squared.sequenceId.toString()).to.equal(
			base.sequenceId.toString()
		);
		expect(squared.hasSufficientNumberOfDataPoints).to.equal(true);
	});

	it('matches the plan reference values', () => {
		// SOL $100, conf $0.05 -> 10,000.000000 and 10.000000
		let sq = squareOraclePriceData(oracleData('100000000', '50000'));
		expect(sq.price.toString()).to.equal('10000000000');
		expect(sq.confidence.toString()).to.equal('10000000');

		// SOL $72.50 -> 5,256.250000
		expect(squarePrice(new BN('72500000')).toString()).to.equal('5256250000');

		// SOL $10,000, conf $1 -> 100,000,000.000000 and 20,000.000000 (BN: no overflow)
		sq = squareOraclePriceData(oracleData('10000000000', '1000000'));
		expect(sq.price.toString()).to.equal('100000000000000');
		expect(sq.confidence.toString()).to.equal('20000000000');
	});

	it('passes non-positive prices through unchanged, like the program', () => {
		for (const price of ['0', '-5']) {
			const sq = squareOraclePriceData(oracleData(price, '1'));
			expect(sq.price.toString()).to.equal(price);
			expect(sq.confidence.toString()).to.equal('1');
		}
	});

	it('is wired into the client factory and oracle ids', () => {
		const client = getOracleClient(
			OracleSource.PYTH_PULL_SQUARED,
			connection,
			undefined
		);
		expect(client).to.be.instanceOf(PythPullSquaredClient);

		expect(getOracleSourceNum(OracleSource.PYTH_PULL_SQUARED)).to.equal(
			OracleSourceNum.PYTH_PULL_SQUARED
		);
		expect(getOracleSourceFromNum(OracleSourceNum.PYTH_PULL_SQUARED)).to.equal(
			'pythPullSquared'
		);

		// Same account, different source -> different oracle id (separate cache entries)
		const feed = new PublicKey('7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE');
		expect(getOracleId(feed, OracleSource.PYTH_PULL_SQUARED)).to.not.equal(
			getOracleId(feed, OracleSource.PYTH_PULL)
		);
	});

	it('encodes as on-chain tag 16 via the regenerated IDL', () => {
		const coder = new BorshCoder(driftIDL as Idl);
		const encoded = coder.types.encode('OracleSource', {
			pythPullSquared: {},
		});
		expect([...encoded]).to.deep.equal([16]);
		expect(coder.types.decode('OracleSource', Buffer.from([16]))).to.deep.equal(
			{ pythPullSquared: {} }
		);
		// existing tags unchanged
		expect([
			...coder.types.encode('OracleSource', { pythPull: {} }),
		]).to.deep.equal([7]);
	});
});
