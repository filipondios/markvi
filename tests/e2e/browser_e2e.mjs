/**
 * Browser E2E over the Rust binary and a temporary copy of example/.
 * Usage: bun run test:e2e
 * Requires Playwright + Chromium (repo devDependency). Does not modify example/.
 */
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { appendFile, cp, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import net from "node:net";

const ROOT = resolve(new URL("../..", import.meta.url).pathname);
const BIN = join(ROOT, "target/debug/markvi");
const VIEW = (p) => `/view/${p}`;

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function waitFor(fn, message, timeout = 10000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout: ${message}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.on("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => res(port));
    });
  });
}

async function withServer(configText, fn) {
  const dir = await mkdtemp(join(tmpdir(), "markvi-e2e-"));
  const vault = join(dir, "notes");
  const config = join(dir, "config.toml");
  const serverLog = join(dir, "server.log");
  let out = "";
  try {
    await cp(join(ROOT, "example"), vault, { recursive: true });
    await writeFile(config, configText);
    const port = await freePort();
    const log = await stat(BIN).catch(() => null);
    assert(log?.isFile(), `binary not found: ${BIN} (cargo build?)`);
    const proc = spawn(BIN, [vault, "--port", String(port), "--config", config], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    proc.stdout.on("data", (d) => (out += d.toString()));
    proc.stderr.on("data", (d) => (out += d.toString()));
    const base = `http://127.0.0.1:${port}`;
    try {
      await waitFor(
        async () => {
          try {
            return (await fetch(`${base}/api/tree`)).ok;
          } catch {
            return false;
          }
        },
        `Rust server did not start on ${port}: ${out}`,
      );
      return await fn({ base, vault, dir });
    } finally {
      proc.kill("SIGTERM");
      await Promise.race([
        new Promise((r) => proc.once("exit", r)),
        new Promise((r) => setTimeout(r, 2000)),
      ]);
      if (proc.exitCode === null) proc.kill("SIGKILL");
      await writeFile(serverLog, out);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function openPage(browser, errors) {
  return browser.newContext({ viewport: { width: 1100, height: 720 } }).then(async (ctx) => {
    const page = await ctx.newPage();
    // Navigating with the editor open may fire a beforeunload; it is accepted.
    page.on("dialog", (d) => d.accept());
    page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`console: ${m.text()} @ ${m.location()?.url ?? ""}`);
    });
    page.on("requestfailed", (r) => {
      // SSE, in-flight reads and link resolution are aborted on navigation/close: expected.
      if (r.failure()?.errorText === "net::ERR_ABORTED" &&
          /\/(api\/(events|file|tree|resolve))?$/.test(new URL(r.url()).pathname)) return;
      errors.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`);
    });
    return page;
  });
}

async function closeEditor(page) {
  if (!(await page.locator(".cm-editor").count())) return;
  await page.keyboard.press("Escape");
  await page.keyboard.press(":");
  await page.keyboard.type("q!");
  await page.keyboard.press("Enter");
  await waitFor(async () => (await page.locator("#status-mode").getAttribute("data-mode")) === "view", "close editor");
}

async function gotoView(page, base, doc) {
  // The editor is restored after reload: it is closed to isolate each check.
  await closeEditor(page);
  await page.goto(`${base}${VIEW(doc)}`);
  await page.waitForSelector("#content h1");
  await page.waitForTimeout(200);
}

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  PASS  ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error: String(error.message ?? error) });
    console.log(`  FAIL  ${name}: ${error.message ?? error}`);
  }
}

async function main() {
  const browser = await chromium.launch();
  try {
    console.log("Rust server — assets, routes and browser functions:");

    await withServer("", async ({ base, vault }) => {
      const errors = [];
      const page = await openPage(browser, errors);

      await check("assets served from Rust (HTML + hashed chunks)", async () => {
        const resp = await fetch(`${base}/`);
        assert(resp.status === 200, `GET / -> ${resp.status}`);
        const html = await resp.text();
        assert(resp.headers.get("content-type")?.includes("text/html"), "content-type of / is not HTML");
        assert(/chunk-[\w-]+\.js/.test(html) && /chunk-[\w-]+\.css/.test(html), "HTML without hashed chunks");
        const refs = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map((m) => m[1]).filter((p) => p !== "/");
        assert(refs.length >= 3, `only ${refs.length} assets referenced`);
        for (const ref of refs) {
          const r = await fetch(`${base}${ref}`);
          assert(r.status === 200, `GET ${ref} -> ${r.status}`);
          assert((await r.arrayBuffer()).byteLength > 0, `${ref} is empty`);
          assert(r.headers.get("etag"), `${ref} without ETag`);
        }
        // Contractual verification of the whole manifest, including assets that
        // are only referenced from the JS bundle (e.g. the cover logo).
        const manifest = JSON.parse(await readFile(join(ROOT, "frontend/dist/manifest.json"), "utf8"));
        for (const [ref, entry] of Object.entries(manifest.assets)) {
          const r = await fetch(`${base}${ref}`);
          assert(r.status === 200, `GET ${ref} -> ${r.status}`);
          assert(r.headers.get("etag") === entry.etag, `ETag of ${ref} differs from the manifest`);
          assert(r.headers.get("content-type") === entry.content_type, `content-type of ${ref} differs`);
        }
      });

      await check("direct path /view/index.md and refresh", async () => {
        await gotoView(page, base, "index.md");
        assert((await page.locator("#content h1").textContent()) === "Welcome to MarkVi", "wrong h1");
        await page.reload();
        await page.waitForSelector("#content h1");
        assert((await page.locator("#content h1").textContent()) === "Welcome to MarkVi", "wrong h1 after refresh");
        assert(page.url().endsWith(VIEW("index.md")), "wrong URL after refresh");
      });

      await check("direct path and refresh with nested prefix", async () => {
        await mkdir(join(vault, "sub"));
        await writeFile(join(vault, "sub/nested.md"), "# Nested\n\nNested content.\n");
        await gotoView(page, base, "sub/nested.md");
        assert((await page.locator("#content h1").textContent()) === "Nested", "wrong nested h1");
        await page.reload();
        await page.waitForSelector("#content h1");
        assert((await page.locator("#content h1").textContent()) === "Nested", "wrong nested h1 after refresh");
      });

      await check("Vim editor: entry, modes and :w save to disk", async () => {
        const marker = "E2E_SAVED_MARKER";
        await gotoView(page, base, "index.md");
        await page.keyboard.press("a");
        await page.locator(".cm-editor").waitFor();
        assert((await page.locator("#status-mode").getAttribute("data-mode")) === "normal", "editor does not start in normal mode");
        await page.keyboard.press("o"); // new line: does not break the document h1
        await waitFor(async () => (await page.locator("#status-mode").getAttribute("data-mode")) === "insert", "insert mode");
        await page.keyboard.type(marker);
        assert(await page.locator("#status-dirty").isVisible(), "change indicator not visible");
        await page.keyboard.press("Escape");
        await waitFor(async () => (await page.locator("#status-mode").getAttribute("data-mode")) === "normal", "normal mode");
        await page.keyboard.press(":");
        await page.keyboard.type("w");
        await page.keyboard.press("Enter");
        await waitFor(async () => (await readFile(join(vault, "index.md"), "utf8")).includes(marker), "saved to disk");
        await waitFor(async () => (await page.locator("#status-state").textContent()) === "Saved", "state is not Saved after :w");
        assert(await page.locator("#status-dirty").isHidden(), "change indicator still visible");
        await page.waitForTimeout(250);
        await page.keyboard.press(":");
        await page.keyboard.type("q!");
        await page.keyboard.press("Enter");
        await waitFor(async () => (await page.locator("#status-mode").getAttribute("data-mode")) === "view", "back to the view");
        await page.locator("#content h1").waitFor({ state: "visible" });
      });

      await check("in-document search (/) and global grep (space + /)", async () => {
        await gotoView(page, base, "index.md");
        await page.keyboard.press("/");
        await page.locator("#prompt").waitFor({ state: "visible" });
        assert((await page.locator("#prompt-prefix").textContent()) === "/", "wrong search prefix");
        await page.keyboard.type("tour");
        assert((await page.locator("#prompt-input").inputValue()) === "tour", "search input did not receive the text");
        await page.keyboard.press("Enter");
        await page.keyboard.press("Escape");
        await waitFor(async () => await page.locator("#prompt").isHidden(), "prompt did not close");

        await page.keyboard.press("Space");
        await page.keyboard.press("/");
        await page.keyboard.type("MarkVi");
        await waitFor(async () => (await page.locator(".grep-row").count()) > 0, "no grep results");
      });

      await check("finder (space + f) opens a file by name", async () => {
        await gotoView(page, base, "index.md");
        await page.keyboard.press("Space");
        await page.keyboard.press("f");
        const input = page.locator('input[placeholder="Find file…"]');
        await input.waitFor({ state: "visible" });
        await page.keyboard.type("wiki");
        assert((await input.inputValue()) === "wiki", "finder did not receive the text");
        // The query is debounced: without waiting for the result, Enter would open
        // the initial selection instead of wiki-links.md.
        await waitFor(
          async () => (await page.locator(".finder-result").allTextContents()).some((t) => t.includes("wiki-links.md")),
          "finder did not show wiki-links.md",
        );
        await page.keyboard.press("Enter");
        await waitFor(() => page.url().endsWith(VIEW("wiki-links.md")), "finder did not open wiki-links.md");
        await page.locator("#content h1").waitFor({ state: "visible" });
        await waitFor(async () => (await page.locator("#content h1").textContent()) === "Wiki links", "wrong h1 after finder");
      });

      await check("backlinks (space + b) on wiki-links.md", async () => {
        await gotoView(page, base, "wiki-links.md");
        await page.keyboard.press("Space");
        await page.keyboard.press("b");
        await waitFor(async () => (await page.locator(".grep-row").count()) > 0, "no backlinks");
      });

      await check("wiki links: rendered links and click navigation", async () => {
        await gotoView(page, base, "index.md");
        const links = page.locator('#content a[href^="/view/"]');
        assert((await links.count()) >= 5, "missing wiki links in index.md");
        await page.locator('#content a[href="/view/wiki-links.md"]').first().click();
        await waitFor(() => page.url().endsWith(VIEW("wiki-links.md")), "click on wiki link did not navigate");
        await page.locator("#content h1").waitFor({ state: "visible" });
        await waitFor(async () => (await page.locator("#content h1").textContent()) === "Wiki links", "wrong h1 after wiki link");
      });

      await check("tabs: multiple tabs, selection and gt", async () => {
        const tabs = page.locator("#tabs .tab-link");
        assert((await tabs.count()) >= 2, "no multiple tabs created");
        assert((await page.locator('#tabs .tab-link[aria-selected="true"]').count()) === 1, "there must be exactly one active tab");
        const before = page.url();
        await page.keyboard.press("g");
        await page.keyboard.press("t");
        await waitFor(() => page.url() !== before, "gt did not change tabs");
      });

      await check("index preview on /", async () => {
        await page.goto(`${base}/`);
        await page.waitForSelector("#content a[data-path]");
        await page.keyboard.press("j"); // focus/selection of the first file -> preview
        await page.locator(".index-preview").waitFor({ state: "visible" });
        await waitFor(async () => (await page.locator(".index-preview-body").textContent())?.length > 3, "preview without content");
      });

      await check("external events: change on disk reloads the open view", async () => {
        const marker = "E2E_EXTERNAL_CHANGE";
        await gotoView(page, base, "index.md");
        await appendFile(join(vault, "index.md"), `\n${marker}\n`);
        await waitFor(
          async () => (await page.locator("#content").textContent()).includes(marker),
          "the browser did not receive the external change (SSE/watcher)",
          15000,
        );
      });

      await check("sanitization: Markdown does not execute scripts or load external resources", async () => {
        await writeFile(
          join(vault, "xss-audit.md"),
          '<script>window.__auditPwned = 1;</script>\n\n<img src="http://evil.example/x.png" onerror="window.__auditPwned2 = 1">\n\n# XSS\n',
        );
        const context = await browser.newContext();
        const probe = await context.newPage();
        const external = [];
        probe.on("request", (request) => {
          if (request.url().includes("evil.example")) external.push(request.url());
        });
        try {
          await gotoView(probe, base, "xss-audit.md");
          assert((await probe.evaluate(() => window.__auditPwned ?? null)) === null, "a Markdown script executed");
          assert((await probe.evaluate(() => window.__auditPwned2 ?? null)) === null, "an image onerror executed");
          assert((await probe.locator("#content script").count()) === 0, "there are injected scripts in the content");
          assert(external.length === 0, `external requests: ${external.join(", ")}`);
        } finally {
          await context.close();
        }
      });

      await check("no page errors or unexpected failed requests", async () => {
        assert(errors.length === 0, errors.join(" | "));
      });

      await page.context().close();
    });

    console.log("Theme configuration:");
    await withServer('theme = "dark"\n', async ({ base }) => {
      const errors = [];
      const page = await openPage(browser, errors);
      await check("dark theme from config.toml", async () => {
        await gotoView(page, base, "index.md");
        assert((await page.evaluate(() => document.documentElement.dataset.theme)) === "dark", "data-theme is not dark");
        await page.reload();
        await page.waitForSelector("#content h1");
        assert((await page.evaluate(() => document.documentElement.dataset.theme)) === "dark", "dark theme does not persist after refresh");
      });
      await check("code blocks and tables follow the dark theme", async () => {
        await gotoView(page, base, "markdown-basics.md");
        const code = await page.evaluate(() => {
          const style = getComputedStyle(document.querySelector("#content pre.code-block"));
          const text = getComputedStyle(document.querySelector("#content pre code"));
          return [style.backgroundColor, text.color].map((value) =>
            value.match(/\d+/g).slice(0, 3).reduce((sum, n) => sum + Number(n), 0),
          );
        });
        assert(code[0] < 200 && code[1] > 500, `light code block in dark theme: ${code}`);
        await gotoView(page, base, "index.md");
        const rule = await page.evaluate(() =>
          getComputedStyle(document.querySelector("#content thead")).borderTopColor,
        );
        const brightness = rule.match(/\d+/g).slice(0, 3).reduce((sum, n) => sum + Number(n), 0);
        assert(brightness < 500, `table border too light: ${rule}`);
      });
      await check("no page errors with dark theme", async () => {
        assert(errors.length === 0, errors.join(" | "));
      });
      await page.context().close();
    });
  } finally {
    await browser.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\nResult: ${results.length - failed.length}/${results.length} checks OK`);
  if (failed.length) {
    console.log("Failures:");
    for (const f of failed) console.log(`  - ${f.name}: ${f.error}`);
    process.exitCode = 1;
  }
}

await main();
