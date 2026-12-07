// Deploys target/devnet/drift.so as an upgradeable program with raw BPF-loader instructions.
//
// Why not `solana program deploy`: devnet (Agave 4.5) only accepts new deployments of SBPF v3
// programs (SIMD-0500), in the final v3 ELF format that platform-tools >= v1.57 emits. The
// installed Solana CLI (3.0.13) can't parse that format, so it refuses to write the buffer. The
// loader itself verifies the ELF on-chain at deploy time, so the CLI isn't needed for that.
//
// Steps (each resumable; a rerun picks up where a failure stopped):
//   1. create + initialize the buffer (keys/<buffer>.json, authority = admin)
//   2. write every chunk that differs from the file (parallel, retried)
//   3. read the buffer back and require it to match the file byte for byte
//   4. simulate DeployWithMaxDataLen (or Upgrade, with --upgrade); only if that succeeds, send it,
//      then read the program data back and require it to match the file
// The buffer's rent is refunded by the loader during the deploy. If a step fails, the buffer
// stays (authority admin) and `solana program close <buffer>` refunds it.
//
//   CLUSTER=devnet npx tsx deploy-program.ts [--buffer keys/deploy-buffer-v3b.json] [--dry-run]
//   CLUSTER=devnet npx tsx deploy-program.ts --upgrade --buffer keys/<new buffer>.json [--dry-run]
//     upgrade the deployed program in place: the admin must be its upgrade authority and the new
//     file must fit the program data account (no resize). Rolling back is the same command with
//     --file pointing at the previous build.
//   (--file and --program override target/devnet/drift.so and keys/drift-program.json, for tests)
import {
	Connection,
	Keypair,
	PublicKey,
	SystemProgram,
	SYSVAR_CLOCK_PUBKEY,
	SYSVAR_RENT_PUBKEY,
	Transaction,
	TransactionInstruction,
	sendAndConfirmTransaction,
} from '@solana/web3.js';
import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { loadKeypair } from './post-pyth-price';

const ROOT = join(__dirname, '..');
const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const BUFFER_HEADER = 37; // UpgradeableLoaderState::Buffer: u32 tag + Option<Pubkey>
const CHUNK = 1000; // keeps each Write transaction under 1,232 bytes
const CONCURRENCY = 4;

const arg = (name: string) => {
	const i = process.argv.indexOf(name);
	return i > 0 ? process.argv[i + 1] : undefined;
};
const u32 = (n: number) => {
	const b = Buffer.alloc(4);
	b.writeUInt32LE(n);
	return b;
};
const u64 = (n: number) => {
	const b = Buffer.alloc(8);
	b.writeBigUInt64LE(BigInt(n));
	return b;
};
const sha = (b: Buffer) =>
	createHash('sha256').update(b).digest('hex').slice(0, 16);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
	const cluster = process.env.CLUSTER ?? 'devnet';
	const rpcUrl =
		process.env.RPC_URL ??
		(cluster === 'devnet'
			? 'https://api.devnet.solana.com'
			: 'http://127.0.0.1:8899');
	const connection = new Connection(rpcUrl, 'confirmed');
	// Send no faster than the endpoint accepts: the public devnet RPC allows ~40 sendTransaction
	// calls per 10 s per IP; Helius's Developer plan allows 5 sendTransaction a second (50 requests a
	// second for everything else). A local validator takes anything.
	const tps = Number(
		process.env.WRITE_TPS ??
			(rpcUrl.includes('api.devnet.solana.com')
				? 3.5
				: rpcUrl.includes('helius-rpc.com')
				? 5
				: 200)
	);
	let nextSendAt = Date.now();
	const pace = async () => {
		const now = Date.now();
		const wait = Math.max(0, nextSendAt - now);
		nextSendAt = Math.max(now, nextSendAt) + 1000 / tps;
		if (wait) await sleep(wait);
	};
	const admin = loadKeypair(join(ROOT, 'keys', 'admin.json'));
	const program = loadKeypair(
		join(ROOT, arg('--program') ?? 'keys/drift-program.json')
	);
	const bufferPath = join(
		ROOT,
		arg('--buffer') ?? 'keys/deploy-buffer-v3b.json'
	);
	if (!existsSync(bufferPath))
		throw new Error(`buffer keypair ${bufferPath} not found`);
	const buffer = loadKeypair(bufferPath);
	const elf = readFileSync(
		join(ROOT, arg('--file') ?? 'target/devnet/drift.so')
	);
	const sbpf = elf.readUInt32LE(48);
	const maxLen = Number(arg('--max-len') ?? Math.ceil(elf.length * 1.1));
	console.log(
		`cluster ${cluster} | program ${program.publicKey.toBase58()} | admin ${admin.publicKey.toBase58()}`
	);
	console.log(
		`file ${elf.length.toLocaleString()} bytes, SBPF v${sbpf}, sha256 ${sha(
			elf
		)}… | max-len ${maxLen.toLocaleString()}`
	);
	const upgrade = process.argv.includes('--upgrade');
	const [programData] = PublicKey.findProgramAddressSync(
		[program.publicKey.toBuffer()],
		LOADER
	);
	const exists = !!(await connection.getAccountInfo(program.publicKey));
	if (exists && !upgrade) {
		throw new Error('program account already exists: rerun with --upgrade');
	}
	if (upgrade) {
		if (!exists) throw new Error('no deployed program to upgrade');
		const pd = await connection.getAccountInfo(programData);
		if (!pd) throw new Error(`program data ${programData.toBase58()} not found`);
		const authority = pd.data[12] === 1 ? new PublicKey(pd.data.subarray(13, 45)) : null;
		if (!authority?.equals(admin.publicKey)) {
			throw new Error(`upgrade authority is ${authority?.toBase58() ?? 'none'}, not the admin`);
		}
		const capacity = pd.data.length - 45; // ProgramData header is 45 bytes
		if (elf.length > capacity) {
			throw new Error(
				`the file (${elf.length.toLocaleString()} bytes) is larger than the program data (${capacity.toLocaleString()}): extend it first`
			);
		}
		console.log(
			`upgrade: program data ${programData.toBase58()} holds ${capacity.toLocaleString()} bytes; the file uses ${elf.length.toLocaleString()}`
		);
	}

	// 1. buffer
	let info = await connection.getAccountInfo(buffer.publicKey);
	if (!info) {
		const lamports = await connection.getMinimumBalanceForRentExemption(
			BUFFER_HEADER + elf.length
		);
		console.log(
			`creating buffer ${buffer.publicKey.toBase58()} (${(
				lamports / 1e9
			).toFixed(4)} SOL rent, refunded at deploy)`
		);
		await sendAndConfirmTransaction(
			connection,
			new Transaction().add(
				SystemProgram.createAccount({
					fromPubkey: admin.publicKey,
					newAccountPubkey: buffer.publicKey,
					lamports,
					space: BUFFER_HEADER + elf.length,
					programId: LOADER,
				}),
				new TransactionInstruction({
					programId: LOADER,
					data: u32(0), // InitializeBuffer
					keys: [
						{ pubkey: buffer.publicKey, isSigner: false, isWritable: true },
						{ pubkey: admin.publicKey, isSigner: false, isWritable: false },
					],
				})
			),
			[admin, buffer]
		);
		info = await connection.getAccountInfo(buffer.publicKey);
	}
	if (!info || !info.owner.equals(LOADER))
		throw new Error('buffer is not owned by the loader');
	if (info.data.length !== BUFFER_HEADER + elf.length) {
		throw new Error(
			`buffer size ${info.data.length} != ${
				BUFFER_HEADER + elf.length
			}; close it and use a new buffer keypair`
		);
	}
	if (!new PublicKey(info.data.subarray(5, 37)).equals(admin.publicKey)) {
		throw new Error('buffer authority is not the admin');
	}

	// 2. write the chunks that differ from the file
	const writeChunk = (offset: number) =>
		new TransactionInstruction({
			programId: LOADER,
			data: Buffer.concat([
				u32(1),
				u32(offset),
				u64(Math.min(CHUNK, elf.length - offset)),
				elf.subarray(offset, offset + CHUNK),
			]),
			keys: [
				{ pubkey: buffer.publicKey, isSigner: false, isWritable: true },
				{ pubkey: admin.publicKey, isSigner: true, isWritable: false },
			],
		});
	for (let round = 1; round <= 6; round++) {
		const current = (await connection.getAccountInfo(
			buffer.publicKey
		))!.data.subarray(BUFFER_HEADER);
		const pending: number[] = [];
		for (let off = 0; off < elf.length; off += CHUNK) {
			if (
				!current
					.subarray(off, off + CHUNK)
					.equals(elf.subarray(off, off + CHUNK))
			)
				pending.push(off);
		}
		if (pending.length === 0) break;
		console.log(
			`round ${round}: writing ${pending.length} of ${Math.ceil(
				elf.length / CHUNK
			)} chunks at ≤${tps}/s (~${Math.ceil(pending.length / tps / 60)} min)`
		);
		let next = 0;
		let done = 0;
		let blockhash = (await connection.getLatestBlockhash()).blockhash;
		let blockhashAt = Date.now();
		const worker = async () => {
			while (next < pending.length) {
				const offset = pending[next++];
				if (Date.now() - blockhashAt > 30_000) {
					blockhash = (await connection.getLatestBlockhash()).blockhash;
					blockhashAt = Date.now();
				}
				const tx = new Transaction({
					feePayer: admin.publicKey,
					recentBlockhash: blockhash,
				}).add(writeChunk(offset));
				tx.sign(admin);
				for (let attempt = 0; attempt < 5; attempt++) {
					try {
						await pace();
						await connection.sendRawTransaction(tx.serialize(), {
							skipPreflight: true,
							maxRetries: 3,
						});
						break;
					} catch (e) {
						await sleep(500 * (attempt + 1)); // rate limits on the public RPC
					}
				}
				if (++done % 500 === 0) console.log(`  sent ${done}/${pending.length}`);
			}
		};
		await Promise.all(Array.from({ length: CONCURRENCY }, worker));
		await sleep(8_000); // let the last writes land before re-checking
	}

	// 3. byte-for-byte check
	const written = (await connection.getAccountInfo(
		buffer.publicKey
	))!.data.subarray(BUFFER_HEADER);
	if (!written.equals(elf))
		throw new Error(
			'buffer still differs from the file after 6 rounds; rerun to resume'
		);
	console.log(
		`buffer verified: ${written.length.toLocaleString()} bytes, sha256 ${sha(
			written
		)}… matches the file`
	);

	// 4. simulate, then deploy (or upgrade)
	if (upgrade) return upgradeProgram(connection, admin, program.publicKey, programData, buffer.publicKey, elf);
	const deployTx = new Transaction().add(
		SystemProgram.createAccount({
			fromPubkey: admin.publicKey,
			newAccountPubkey: program.publicKey,
			lamports: await connection.getMinimumBalanceForRentExemption(36),
			space: 36,
			programId: LOADER,
		}),
		new TransactionInstruction({
			programId: LOADER,
			data: Buffer.concat([u32(2), u64(maxLen)]), // DeployWithMaxDataLen
			keys: [
				{ pubkey: admin.publicKey, isSigner: true, isWritable: true },
				{ pubkey: programData, isSigner: false, isWritable: true },
				{ pubkey: program.publicKey, isSigner: false, isWritable: true },
				{ pubkey: buffer.publicKey, isSigner: false, isWritable: true },
				{ pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
				{ pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
				{ pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
				{ pubkey: admin.publicKey, isSigner: true, isWritable: false },
			],
		})
	);
	deployTx.feePayer = admin.publicKey;
	deployTx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
	deployTx.sign(admin, program);
	const sim = await connection.simulateTransaction(deployTx);
	const logs = (sim.value.logs ?? []).filter((l) => !/^Program 1111/.test(l));
	console.log(
		`simulated deploy: ${
			sim.value.err ? `FAILED ${JSON.stringify(sim.value.err)}` : 'ok'
		}\n  ${logs.join('\n  ')}`
	);
	if (sim.value.err)
		throw new Error(
			'deploy simulation failed; the buffer is kept (close it to refund)'
		);
	if (process.argv.includes('--dry-run'))
		return console.log('dry run: not deploying');

	const sig = await sendAndConfirmTransaction(
		connection,
		deployTx,
		[admin, program],
		{ commitment: 'confirmed' }
	);
	console.log(`deployed: ${sig}`);
	const pd = await connection.getAccountInfo(programData);
	const onChain = pd?.data.subarray(45, 45 + elf.length); // ProgramData header is 45 bytes
	if (!onChain?.equals(elf))
		throw new Error('deployed program bytes differ from the file');
	console.log(
		`program data ${programData.toBase58()}: ${pd!.data.length.toLocaleString()} bytes, ${(
			pd!.lamports / 1e9
		).toFixed(4)} SOL; bytes match the file (sha256 ${sha(onChain)}…)`
	);
}

// exit explicitly: web3.js keeps the WebSocket it opened for confirmations alive
main()
	.then(() => process.exit(0))
	.catch((e) => {
	console.error(e instanceof Error ? e.message : e);
	process.exit(1);
});

/** Upgrade in place from a verified buffer: simulate, send, then compare the program data with the file. */
async function upgradeProgram(
	connection: Connection,
	admin: Keypair,
	program: PublicKey,
	programData: PublicKey,
	buffer: PublicKey,
	elf: Buffer
) {
	const tx = new Transaction().add(
		new TransactionInstruction({
			programId: LOADER,
			data: u32(3), // Upgrade
			keys: [
				{ pubkey: programData, isSigner: false, isWritable: true },
				{ pubkey: program, isSigner: false, isWritable: true },
				{ pubkey: buffer, isSigner: false, isWritable: true },
				{ pubkey: admin.publicKey, isSigner: false, isWritable: true }, // spill: the buffer's rent comes back here
				{ pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
				{ pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
				{ pubkey: admin.publicKey, isSigner: true, isWritable: false }, // upgrade authority
			],
		})
	);
	tx.feePayer = admin.publicKey;
	tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
	tx.sign(admin);
	const sim = await connection.simulateTransaction(tx);
	const logs = (sim.value.logs ?? []).filter((l) => !/^Program 1111/.test(l));
	console.log(
		`simulated upgrade: ${sim.value.err ? `FAILED ${JSON.stringify(sim.value.err)}` : 'ok'}\n  ${logs.join('\n  ')}`
	);
	if (sim.value.err) throw new Error('upgrade simulation failed; the buffer is kept (close it to refund)');
	if (process.argv.includes('--dry-run')) return console.log('dry run: not upgrading');

	const sig = await sendAndConfirmTransaction(connection, tx, [admin], { commitment: 'confirmed' });
	console.log(`upgraded: ${sig}`);
	const pd = await connection.getAccountInfo(programData);
	const onChain = pd?.data.subarray(45, 45 + elf.length);
	const rest = pd?.data.subarray(45 + elf.length);
	if (!onChain?.equals(elf) || !rest?.every((b) => b === 0))
		throw new Error('program data differs from the file after the upgrade');
	console.log(
		`program data ${programData.toBase58()}: bytes match the file (sha256 ${sha(onChain)}…), the rest is zero`
	);
}
