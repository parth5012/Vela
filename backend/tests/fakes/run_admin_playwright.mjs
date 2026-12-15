import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--") && i + 1 < argv.length) {
      args[token.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

const ADMIN_PATH = "/admin";

async function navigateToAdmin(page, baseUrl) {
  const response = await page.goto(`${baseUrl}${ADMIN_PATH}`, { waitUntil: "domcontentloaded" });
  assert.ok(response, `Expected HTTP response for ${ADMIN_PATH}`);
  assert.equal(response.status(), 200, `Expected 200 on ${ADMIN_PATH}, got ${response.status()}`);
  return response;
}

async function submitLogin(page, apiKey) {
  const input = page
    .locator(
      'input[name="apiKey"], input[name="vela_api_key"], input[placeholder*="VELA_API_KEY" i], input[type="password"]'
    )
    .first();
  await input.waitFor({ state: "visible", timeout: 5000 });
  await input.fill(apiKey);
  const submitBtn = page
    .locator(
      'button[type="submit"], button:has-text("Unlock"), button:has-text("Sign in"), button:has-text("Connect"), button:has-text("Login")'
    )
    .first();
  await submitBtn.click();
}

async function runRenderFlow(page, baseUrl, apiKey) {
  await navigateToAdmin(page, baseUrl);

  await submitLogin(page, "wrong-vela-api-key");
  await page
    .locator("text=/invalid|unauthorized|401/i")
    .first()
    .waitFor({ state: "visible", timeout: 5000 });

  await submitLogin(page, apiKey);

  const categories = [
    "Core",
    "Database",
    "External tools",
    "Gateways",
    "Google OAuth",
    "LLM fallbacks",
    "Embeddings",
    "Push",
  ];
  for (const category of categories) {
    await page.getByText(category, { exact: false }).first().waitFor({ state: "visible", timeout: 5000 });
  }

  const googleRow = page.locator('[data-key="GOOGLE_API_KEY"]').first();
  await googleRow.waitFor({ state: "visible", timeout: 5000 });
  const googleInput = googleRow.locator("input").first();
  assert.equal(await googleInput.getAttribute("type"), "password", "Secret input must default to type=password");

  const toggleMaskBtn = googleRow
    .locator(
      'button[aria-label*="reveal" i], button[aria-label*="show" i], button[aria-label*="hide" i], button:has-text("Show"), button:has-text("Reveal"), button:has-text("Hide")'
    )
    .first();
  await toggleMaskBtn.click();
  assert.equal(await googleInput.getAttribute("type"), "text", "Reveal toggle should show secret input");
  await toggleMaskBtn.click();
  assert.equal(await googleInput.getAttribute("type"), "password", "Second click should re-mask secret input");

  const connectBox = page.locator('[data-testid="connect-app-box"], #connect-app-box').first();
  await connectBox.waitFor({ state: "visible", timeout: 5000 });
  const connectText = await connectBox.innerText();
  assert.ok(connectText.includes(baseUrl), `Connect box must show backend URL ${baseUrl}`);
  assert.ok(connectText.includes(apiKey), "Connect box must show VELA_API_KEY");

  const tavilyInput = page.locator('[data-key="TAVILY_API_KEY"] input, input[name="TAVILY_API_KEY"]').first();
  await tavilyInput.fill("tvly-playwright-e2e-value");

  await page.locator('button:has-text("Save")').first().click();

  const pendingBox = page.locator('[data-testid="pending-changes"], #pending-changes').first();
  await pendingBox.waitFor({ state: "visible", timeout: 5000 });
  await pendingBox.getByText("TAVILY_API_KEY", { exact: false }).waitFor({ state: "visible", timeout: 5000 });

  await page.locator('button:has-text("Apply")').first().click();

  const deployBox = page.locator('[data-testid="deploy-status"], #deploy-status').first();
  await deployBox.waitFor({ state: "visible", timeout: 5000 });
  await deployBox.getByText(/dep-|created|live/i).first().waitFor({ state: "visible", timeout: 5000 });
}

async function runNonRenderFlow(page, baseUrl, apiKey) {
  await navigateToAdmin(page, baseUrl);

  await submitLogin(page, apiKey);
  await page.locator("text=/render/i").first().waitFor({ state: "visible", timeout: 5000 });
  await page.locator("text=/503|only available on render|not running on render/i").first().waitFor({ state: "visible", timeout: 5000 });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const baseUrl = args.url;
  const apiKey = args["api-key"];
  const mode = args.mode || "render";

  assert.ok(baseUrl, "--url is required");
  assert.ok(apiKey, "--api-key is required");

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    if (mode === "render") {
      await runRenderFlow(page, baseUrl, apiKey);
    } else if (mode === "non-render") {
      await runNonRenderFlow(page, baseUrl, apiKey);
    } else {
      throw new Error(`Unknown --mode: ${mode}`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
