import {
  BaseSignerWalletAdapter,
  isVersionedTransaction,
  WalletNotConnectedError,
  WalletReadyState,
  type WalletName,
} from "@solana/wallet-adapter-base";
import { Keypair, type Transaction, type VersionedTransaction } from "@solana/web3.js";

export const DevWalletName = "Dev wallet" as WalletName<"Dev wallet">;

const STORAGE_KEY = "sol2-perp:dev-wallet";

// Plain key-shaped glyph; data URI so the wallet modal needs no network request.
const ICON =
  "data:image/svg+xml;base64," +
  btoa(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#a3a3a3" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3"/></svg>',
  );

/**
 * Test-only wallet for localnet (and devnet with DEV_WALLET=1): a keypair kept in this
 * browser's localStorage, so it survives reloads. Never use it for real funds.
 * Phantom stays available through its adapter (the only other wallet the app offers).
 */
export class DevWalletAdapter extends BaseSignerWalletAdapter {
  name = DevWalletName;
  url = "https://github.com/anza-xyz/wallet-adapter";
  icon = ICON;
  supportedTransactionVersions = new Set(["legacy", 0] as const);

  private keypair: Keypair | null = null;

  get connecting() {
    return false;
  }

  get publicKey() {
    return this.keypair?.publicKey ?? null;
  }

  get readyState() {
    return typeof window === "undefined" ? WalletReadyState.Unsupported : WalletReadyState.Loadable;
  }

  async connect(): Promise<void> {
    let stored = window.localStorage.getItem(STORAGE_KEY);
    if (!stored) {
      stored = JSON.stringify(Array.from(Keypair.generate().secretKey));
      window.localStorage.setItem(STORAGE_KEY, stored);
    }
    this.keypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(stored)));
    this.emit("connect", this.keypair.publicKey);
  }

  async disconnect(): Promise<void> {
    this.keypair = null;
    this.emit("disconnect");
  }

  async signTransaction<T extends Transaction | VersionedTransaction>(transaction: T): Promise<T> {
    if (!this.keypair) throw new WalletNotConnectedError();
    if (isVersionedTransaction(transaction)) {
      transaction.sign([this.keypair]);
    } else {
      transaction.partialSign(this.keypair);
    }
    return transaction;
  }
}
