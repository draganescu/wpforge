// Post-generation structural hardening (the "belt"). Boots the freshly written
// site in WordPress Playground, runs the deterministic layout audit across the
// template surfaces, and appends targeted overrides to the theme stylesheet for
// the site-specific defects the universal foundation can't name (a generated
// section going position:fixed, a tall empty band, horizontal overflow). No LLM
// — every fix here is a computed fact with one correct answer.
import fs from "node:fs";
import path from "node:path";
import type { Config } from "./config";
import { auditTargets, ensureBlueprint, extractPhpFatal, launchBrowser, previewTargets, startServer } from "./preview";
import { buildAuditCss, type LayoutReport } from "./audit";
import { log } from "./util";

export interface HardenResult {
  fixCount: number;
  reports: LayoutReport[];
  /** set when the generated site fails to boot (a PHP fatal) — it won't work as-is */
  bootError?: string;
}

type BootRetry =
  | { status: "booted" } // transient flake — the site is fine
  | { status: "fatal"; message: string } // the generated code is broken
  | { status: "env"; message: string }; // our environment failed, not the site

/** Re-boot with WP_DEBUG (+ fatal handler disabled) to capture the precise PHP
 *  fatal, then stop. Only called when the normal (clean) boot already failed,
 *  so the cost is paid only on a broken site. Distinguishes a site that is
 *  actually broken from a flaky/impossible environment — blaming the generated
 *  code for a 120s core-download timeout would send the user debugging PHP
 *  that is fine. */
async function captureBootFatal(cfg: Config, outDir: string, blueprint: string): Promise<BootRetry> {
  try {
    const s = await startServer(outDir, blueprint, { port: cfg.port, wp: cfg.wp, debug: true });
    s.stop();
    return { status: "booted" };
  } catch (e) {
    const msg = (e as Error)?.message ?? "";
    const fatal = extractPhpFatal(msg);
    if (fatal) return { status: "fatal", message: fatal };
    // An exit before ready with no extractable fatal is still the site's doing;
    // a readiness timeout or spawn failure is ours.
    if (/exited \(code/.test(msg)) return { status: "fatal", message: msg.trim() || "unknown boot error" };
    return { status: "env", message: msg || "unknown environment error" };
  }
}

function themeCssPath(outDir: string): string {
  const themesDir = path.join(outDir, "wp-content", "themes");
  const slug = fs.readdirSync(themesDir).find((d) => fs.statSync(path.join(themesDir, d)).isDirectory());
  if (!slug) throw new Error(`No theme found under ${themesDir}`);
  return path.join(themesDir, slug, "style.css");
}

function cptKeys(outDir: string): string[] {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(outDir, "wpforge-manifest.json"), "utf8"));
    return (m?.brief?.postTypes ?? []).map((p: { key: string }) => p.key).filter(Boolean);
  } catch {
    return [];
  }
}

/** Boot → audit → append deterministic structural overrides. Returns how many
 *  fixes were applied and what was reported-but-not-auto-fixed (e.g. contrast). */
export async function hardenOutput(cfg: Config, outDir: string): Promise<HardenResult> {
  const cssPath = themeCssPath(outDir);
  const blueprint = ensureBlueprint(outDir);
  const note = (m: string) => log.info(m);

  // Boot FIRST — the PHP-fatal smoke test is the loudest "doesn't just work"
  // signal there is and needs only Playground, never Chrome. The browser comes
  // after, and losing it degrades to "audit skipped", not "smoke test lost".
  let server;
  try {
    server = await startServer(outDir, blueprint, { port: cfg.port, wp: cfg.wp, verbose: cfg.verbose });
  } catch (bootErr) {
    const retry = await captureBootFatal(cfg, outDir, blueprint);
    if (retry.status === "booted") {
      log.info("first boot flaked but a retry booted clean — transient; skipping the layout audit this run");
      return { fixCount: 0, reports: [] };
    }
    if (retry.status === "env") throw bootErr; // caller reports "verify skipped", not "your site is broken"
    return { fixCount: 0, reports: [], bootError: retry.message };
  }

  let browser;
  try {
    browser = await launchBrowser(note);
  } catch (e) {
    server.stop();
    log.warn(`no usable browser for the layout audit (${(e as Error)?.message ?? e}) — boot verified OK, audit skipped`);
    return { fixCount: 0, reports: [] };
  }
  try {
    const { fixesBySurface, reports } = await auditTargets(browser, server.baseUrl, previewTargets(cptKeys(outDir)), note);
    const currentCss = fs.readFileSync(cssPath, "utf8");
    const cssBlock = buildAuditCss(fixesBySurface, currentCss);
    // Count the rules actually written (buildAuditCss dedupes by selector+kind
    // and skips rules a previous pass already appended) — one "}" per rule line.
    const fixCount = cssBlock.split("\n").filter((l) => l.endsWith("}") && !l.startsWith("/*")).length;
    if (cssBlock) {
      fs.writeFileSync(cssPath, currentCss.trimEnd() + "\n" + cssBlock);
    }
    return { fixCount, reports };
  } finally {
    server.stop();
    await browser.close().catch(() => {});
  }
}
