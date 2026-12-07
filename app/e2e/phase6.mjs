// Phase 6 end-to-end run on devnet with two funded dev-wallet keypairs, in steps, so the positions
// can be held through funding periods in between:
//
//   node e2e/phase6.mjs open        A: faucet, deposit $333.33, long $1,000 (3x); B: the same, short
//   node e2e/phase6.mjs imbalance   C: faucet, deposit, long $10,000: longs outnumber shorts, so mark > index
//   node e2e/phase6.mjs shots LABEL screenshots of both wallets' screens, named e2e-{a,b}-LABEL.png
//   node e2e/phase6.mjs close       C closes first (so A's and B's exits aren't skewed), then A and B;
//                                   realized PnL settles into collateral
//
// E2E_KEYPAIRS=keys/e2e-a.json,keys/e2e-b.json[,keys/e2e-c.json] (A and B required; C for the imbalance),
// E2E_IMBALANCE_SIZE / E2E_IMBALANCE_DEPOSIT (default 10000 / 3400), UI_URL (default
// http://127.0.0.1:3417), SHOTS_DIR (default docs/img/e2e). Needs the app running with the dev wallet
// (DEV_WALLET=1 on devnet).
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const BASE = process.env.UI_URL ?? "http://127.0.0.1:3417";
// the trading app's path: /trade (the landing page is at /); APP_PATH=/ for builds before the landing page
const APP_PATH = process.env.APP_PATH ?? "/trade";
const OUT = process.env.SHOTS_DIR ?? path.join(import.meta.dirname, "..", "..", "docs", "img", "e2e");
const DEPOSIT = process.env.E2E_DEPOSIT ?? "333.33";
const SIZE = process.env.E2E_SIZE ?? "1000";
const KEYPAIRS = (process.env.E2E_KEYPAIRS ?? "").split(",").filter(Boolean);
const [step, label] = process.argv.slice(2);
const usageOk =
  KEYPAIRS.length >= 2 &&
  ["open", "imbalance", "shots", "close"].includes(step) &&
  !(step === "shots" && !label) &&
  !(step === "imbalance" && KEYPAIRS.length < 3);
if (!usageOk) {
  console.error("usage: E2E_KEYPAIRS=a.json,b.json[,c.json] node e2e/phase6.mjs open | imbalance | shots LABEL | close");
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });

const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args);
const text = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();

async function toast(page, wanted) {
  const t = page.locator("[data-sonner-toast]").filter({ hasText: wanted }).first();
  await t.waitFor({ timeout: 90_000 });
  return text(t);
}

async function failIfErrorToast(page) {
  const err = page.locator('[data-sonner-toast][data-type="error"]').first();
  if (await err.count()) throw new Error(`error toast: ${await text(err)}`);
}

async function connect(browser, name, keypairPath) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  // the dev wallet keeps its secret key (JSON byte array) under this localStorage key
  const secret = readFileSync(keypairPath, "utf8").trim();
  await context.addInitScript((s) => window.localStorage.setItem("sol2-perp:dev-wallet", s), secret);
  const page = await context.newPage();
  page.on("pageerror", (e) => log(`[${name} pageerror] ${e.message.slice(0, 200)}`));
  page.on("response", (r) => r.status() >= 400 && log(`[${name} http ${r.status()}] ${r.url()}`));
  await page.goto(new URL(APP_PATH, BASE).href);
  await page.getByRole("heading", { name: "Trade SOL²" }).waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: /select wallet/i }).click();
  await page.locator(".wallet-adapter-modal-list li button", { hasText: "Dev wallet" }).click();
  await page.getByRole("button", { name: /Get 10,000 test USDC/ }).waitFor();
  log(`${name}: connected`);
  return page;
}

const card = (page, heading) =>
  page.locator('[data-slot="card"]', { has: page.getByRole("heading", { name: heading }) });
// the account panel's Positions table, and the close action its position row has
const positions = (page) => page.getByRole("table", { name: "Positions" });
const closeButton = (page) => page.getByRole("button", { name: "Close position at market" });

async function settle(page) {
  // let the client's pollers refresh market, account and chart data before a screenshot
  await page.waitForTimeout(4000);
}

// The trade box takes the collateral to commit and a leverage; the position is amount × leverage.
// A notional on a given deposit: the leverage that fits (3% under the deposit, max 5x) and its amount.
async function enterPosition(page, notional, collateral) {
  const leverage = Math.min(5, Math.ceil((notional / (collateral * 0.97)) * 10) / 10);
  await page.getByLabel("Amount (USDC)").fill((notional / leverage).toFixed(2));
  const slider = page.getByRole("slider", { name: /leverage/i });
  await slider.focus();
  await slider.press("Home"); // 1.0x
  for (let i = 0; i < Math.round((leverage - 1) * 10); i++) await slider.press("ArrowRight"); // 0.1x steps
}

async function open(page, name, side, size = SIZE, deposit = DEPOSIT) {
  await page.getByRole("button", { name: /Get 10,000 test USDC/ }).click();
  log(`${name}: ${await toast(page, "Received")}`);
  await page.getByLabel("Amount", { exact: true }).fill(deposit);
  await page.getByRole("button", { name: "Deposit USDC" }).click();
  log(`${name}: ${await toast(page, "Deposited")}`);
  await page.getByText("Free collateral").waitFor();
  if (side === "short") await page.getByRole("button", { name: "Short", exact: true }).click();
  await enterPosition(page, Number(size), Number(deposit));
  const submit = page.getByRole("button", { name: new RegExp(`^${side === "long" ? "Long" : "Short"} \\$`) });
  await submit.waitFor();
  log(`${name}: estimate ${await text(page.getByLabel("Order estimate"))}`);
  await submit.click();
  log(`${name}: ${await toast(page, "filled")}`);
  await closeButton(page).waitFor();
  await failIfErrorToast(page);
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  if (step === "imbalance") {
    const page = await connect(browser, "C", KEYPAIRS[2]);
    await open(page, "C", "long", process.env.E2E_IMBALANCE_SIZE ?? "10000", process.env.E2E_IMBALANCE_DEPOSIT ?? "3400");
    await settle(page);
    await page.screenshot({ path: path.join(OUT, "e2e-c-open.png"), fullPage: true });
    log(`C open: ${(await text(positions(page))).slice(0, 320)}`);
    log("OK");
    await browser.close();
    process.exit(0);
  }
  if (step === "close" && KEYPAIRS[2]) {
    const page = await connect(browser, "C", KEYPAIRS[2]);
    const hasPosition = await closeButton(page)
      .waitFor({ timeout: 30_000 })
      .then(() => true)
      .catch(() => false);
    if (hasPosition) {
      await closeButton(page).click();
      log(`C: ${await toast(page, "Position closed")}`);
      await page.getByText("No open positions yet").waitFor();
      await failIfErrorToast(page);
    } else log("C: no open position");
  }
  const sides = [["A", "long"], ["B", "short"]];
  const pages = [];
  for (const [i, [name, side]] of sides.entries()) {
    const page = await connect(browser, name, KEYPAIRS[i]);
    if (step === "open") await open(page, name, side);
    if (step !== "close") await closeButton(page).waitFor({ timeout: 60_000 });
    pages.push([name, page]);
  }
  if (step === "close") {
    for (const [name, page] of pages) {
      await closeButton(page).waitFor({ timeout: 60_000 });
      await closeButton(page).click();
      log(`${name}: ${await toast(page, "Position closed")}`);
      await page.getByText("No open positions yet").waitFor();
      await failIfErrorToast(page);
    }
  }
  const shotLabel = step === "open" ? "open" : step === "close" ? "closed" : label;
  for (const [name, page] of pages) {
    await settle(page);
    const file = path.join(OUT, `e2e-${name.toLowerCase()}-${shotLabel}.png`);
    await page.screenshot({ path: file, fullPage: true });
    const summary = step === "close" ? await text(card(page, "Account")) : await text(positions(page));
    log(`${name} ${shotLabel}: ${summary.slice(0, 320)}`);
    log(`${name}: screenshot ${path.relative(process.cwd(), file)}`);
  }
  log("OK");
} finally {
  await browser.close();
}
