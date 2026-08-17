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

/** Re-boot with WP_DEBUG on to capture the precise PHP fatal, then stop. Only
 *  called when the normal (clean) boot already failed, so the cost is paid only
 *  on a broken site. */
async function captureBootFatal(cfg: Config, outDir: string, blueprint: string): Promise<string | null> {
  try {
    const s = await startServer(outDir, blueprint, { port: cfg.port, wp: cfg.wp, debug: true });
    s.stop(); // booted fine on retry — transient, no fatal to report
    return null;
  } catch (e) {
    return extractPhpFatal((e as Error)?.message ?? "") ?? ((e as Error)?.message ?? null);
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

  const browser = await launchBrowser(note);
  let server;
  try {
    server = await startServer(outDir, blueprint, { port: cfg.port, wp: cfg.wp, verbose: cfg.verbose });
  } catch (bootErr) {
    // The site won't boot — a PHP fatal. This is the loudest "doesn't just
    // work" signal there is; capture the exact error and report it up.
    await browser.close().catch(() => {});
    const fatal = (await captureBootFatal(cfg, outDir, blueprint)) ?? ((bootErr as Error)?.message ?? "unknown boot error");
    return { fixCount: 0, reports: [], bootError: fatal };
  }
  try {
    const { fixesBySurface, reports } = await auditTargets(browser, server.baseUrl, previewTargets(cptKeys(outDir)), note);
    const cssBlock = buildAuditCss(fixesBySurface);
    // Count the unique rules actually written (buildAuditCss dedupes by selector+kind).
    const unique = new Set<string>();
    for (const s of fixesBySurface) for (const f of s.fixes) unique.add(`${f.selector}::${f.kind}`);
    if (cssBlock) {
      fs.writeFileSync(cssPath, fs.readFileSync(cssPath, "utf8").trimEnd() + "\n" + cssBlock);
    }
    return { fixCount: unique.size, reports };
  } finally {
    server.stop();
    await browser.close().catch(() => {});
  }
}
