// End-to-end UI check with two in-browser dev wallets (separate browser contexts, so separate
// keys): A deposits $333.33 and goes long $1,000 (3x), B does the same short, then both close.
// Uses the system Chrome through playwright-core (no browser download).
//
//   UI_URL=http://127.0.0.1:3417 SHOTS_DIR=/tmp/shots node e2e/ui-smoke.mjs
// Needs the app running with the dev wallet enabled (CLUSTER=localnet, or DEV_WALLET=1).
// On devnet, wallets need devnet SOL: E2E_KEYPAIRS=a.json,b.json injects funded keypairs.
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const BASE = process.env.UI_URL ?? "http://127.0.0.1:3417";
// the trading app's path: /trade (the landing page is at /); APP_PATH=/ for builds before the landing page
const APP_PATH = process.env.APP_PATH ?? "/trade";
const OUT = process.env.SHOTS_DIR ?? path.join(import.meta.dirname, "screenshots");
const DEPOSIT = process.env.E2E_DEPOSIT ?? "333.33";
const KEYPAIRS = (process.env.E2E_KEYPAIRS ?? "").split(",").filter(Boolean);
const SIZE = process.env.E2E_SIZE ?? "1000";
mkdirSync(OUT, { recursive: true });

const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args);

async function toast(page, text) {
  const t = page.locator("[data-sonner-toast]").filter({ hasText: text }).first();
  await t.waitFor({ timeout: 90_000 });
  return (await t.innerText()).replace(/\s+/g, " ").trim();
}

async function failIfErrorToast(page) {
  const err = page.locator('[data-sonner-toast][data-type="error"]').first();
  if (await err.count()) throw new Error(`error toast: ${(await err.innerText()).replace(/\s+/g, " ")}`);
}

async function openTrader(browser, name, viewport, keypairPath) {
  const context = await browser.newContext({ viewport });
  if (keypairPath) {
    // the dev wallet keeps its secret key (JSON byte array) under this localStorage key
    const secret = readFileSync(keypairPath, "utf8").trim();
    await context.addInitScript((s) => window.localStorage.setItem("sol2-perp:dev-wallet", s), secret);
  }
  const page = await context.newPage();
  page.on("console", (m) => m.type() === "error" && log(`[${name} console] ${m.text().slice(0, 200)}`));
  page.on("pageerror", (e) => log(`[${name} pageerror] ${e.message.slice(0, 200)}`));
  page.on("response", (r) => r.status() >= 400 && log(`[${name} http ${r.status()}] ${r.url()}`));
  await page.goto(new URL(APP_PATH, BASE).href);
  await page.getByRole("heading", { name: "Trade SOL²" }).waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: /select wallet/i }).click();
  await page.locator(".wallet-adapter-modal-list li button", { hasText: "Dev wallet" }).click();
  await page.getByRole("button", { name: /Get 10,000 test USDC/ }).waitFor();
  log(`${name}: dev wallet connected`);
  return { context, page };
}

async function fundAndTrade(page, name, side) {
  await page.getByRole("button", { name: /Get 10,000 test USDC/ }).click();
  log(`${name}: ${await toast(page, "Received")}`);
  await page.getByLabel("Amount", { exact: true }).fill(DEPOSIT);
  await page.getByRole("button", { name: "Deposit USDC" }).click();
  log(`${name}: ${await toast(page, "Deposited")}`);
  await page.getByText("Free collateral").waitFor();

  if (side === "short") await page.getByRole("button", { name: "Short", exact: true }).click();
  await enterPosition(page, Number(SIZE), Number(DEPOSIT));
  const submit = page.getByRole("button", { name: new RegExp(`^${side === "long" ? "Long" : "Short"} \\$`) });
  await submit.waitFor();
  const estimate = (await page.getByLabel("Order estimate").innerText()).replace(/\s+/g, " ");
  log(`${name}: estimate ${estimate}`);
  await submit.click();
  log(`${name}: ${await toast(page, "filled")}`);
  await page.getByText("Unrealized PnL").waitFor();
  await failIfErrorToast(page);
}

async function positionSummary(page) {
  const card = page.locator('[data-slot="card"]', { has: page.getByRole("heading", { name: "Position" }) });
  return (await card.innerText()).replace(/\s+/g, " ").slice(0, 400);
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

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const a = await openTrader(browser, "A", { width: 1280, height: 1000 }, KEYPAIRS[0]);
  await a.page.screenshot({ path: path.join(OUT, "01-connected.png"), fullPage: true });
  await fundAndTrade(a.page, "A", "long");
  log(`A position: ${await positionSummary(a.page)}`);

  const b = await openTrader(browser, "B", { width: 1280, height: 1000 }, KEYPAIRS[1]);
  await fundAndTrade(b.page, "B", "short");
  log(`B position: ${await positionSummary(b.page)}`);

  await a.page.waitForTimeout(2500); // let A's poller pick up B's trade (open interest)
  await a.page.screenshot({ path: path.join(OUT, "02-long-open-desktop.png"), fullPage: true });

  // chart hover tooltip
  const chart = a.page.getByRole("group", { name: /SOL² index and mark price chart/ });
  const box = await chart.boundingBox();
  if (box) {
    await a.page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4);
    await a.page.waitForTimeout(300);
    await chart.screenshot({ path: path.join(OUT, "03-chart-hover.png") });
  }

  await a.page.setViewportSize({ width: 390, height: 844 });
  await a.page.waitForTimeout(500);
  await a.page.screenshot({ path: path.join(OUT, "04-mobile.png"), fullPage: true });
  await a.page.setViewportSize({ width: 768, height: 1024 });
  await a.page.waitForTimeout(500);
  await a.page.screenshot({ path: path.join(OUT, "04-tablet.png"), fullPage: true });
  await a.page.setViewportSize({ width: 1280, height: 1000 });

  for (const [name, t] of [["A", a], ["B", b]]) {
    await t.page.getByRole("button", { name: "Close position" }).click();
    log(`${name}: ${await toast(t.page, "Position closed")}`);
    await t.page.getByText("No open position").waitFor();
    await failIfErrorToast(t.page);
  }
  await a.page.waitForTimeout(1500);
  await a.page.screenshot({ path: path.join(OUT, "05-closed.png"), fullPage: true });
  const account = a.page.locator('[data-slot="card"]', { has: a.page.getByRole("heading", { name: "Account" }) });
  log(`A account after close: ${(await account.innerText()).replace(/\s+/g, " ").slice(0, 200)}`);
  log("OK");
} finally {
  await browser.close();
}
