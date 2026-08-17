import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPreviewBlueprint, extractPhpFatal, previewTargets } from "./preview";

test("extractPhpFatal pulls a PHP fatal with its location out of boot output", () => {
  const out = `<b>Fatal error</b>:  Uncaught Error: Call to undefined function load_theme_text_domain() in /wordpress/wp-content/themes/kiez-yoga/functions.php:42`;
  const fatal = extractPhpFatal(out);
  assert.ok(fatal);
  assert.match(fatal!, /Call to undefined function/);
  assert.match(fatal!, /functions\.php/);
});

test("extractPhpFatal ignores the CLI's own Node-side crashes (no PHP context)", () => {
  assert.equal(extractPhpFatal("Uncaught TypeError: Cannot read properties of undefined (reading 'mount')"), null);
});

test("extractPhpFatal returns null for clean output", () => {
  assert.equal(extractPhpFatal("Ready! WordPress is running on http://127.0.0.1:9400"), null);
});

test("buildPreviewBlueprint activates theme then plugins in order, logs in, lands on admin", () => {
  const bp = buildPreviewBlueprint("acme", ["acme-content-model", "acme-contact-form", "acme-seed"]);
  assert.equal(bp.login, true);
  assert.equal(bp.landingPage, "/wp-admin/");
  // theme is activated before any plugin
  const activate = bp.steps.filter((s) => s.step === "activateTheme" || s.step === "activatePlugin");
  assert.deepEqual(activate, [
    { step: "activateTheme", themeFolderName: "acme" },
    { step: "activatePlugin", pluginPath: "acme-content-model/acme-content-model.php" },
    { step: "activatePlugin", pluginPath: "acme-contact-form/acme-contact-form.php" },
    { step: "activatePlugin", pluginPath: "acme-seed/acme-seed.php" },
  ]);
  // ships an mu-plugin that hides the admin bar from screenshots
  assert.ok(bp.steps.some((s) => s.step === "writeFile" && String(s.path).includes("mu-plugins")));
});

test("previewTargets covers each template surface with plain-permalink-safe URLs", () => {
  const t = previewTargets(["class"]);
  const surfaces = t.map((x) => x.surface);
  assert.ok(surfaces.includes("front-page"));
  assert.ok(surfaces.includes("front-page (mobile)"));
  assert.ok(surfaces.includes("archive"));
  assert.ok(surfaces.includes("search"));
  assert.ok(surfaces.includes("404"));
  assert.ok(surfaces.includes("page"));
  assert.ok(surfaces.includes("single"));
  assert.ok(surfaces.includes("archive-class"));
  assert.ok(surfaces.includes("single-class"));
  // static URLs use ?query args so they resolve under WordPress default permalinks
  const archive = t.find((x) => x.surface === "archive")!;
  assert.equal(archive.url, "/?author=1");
  const cptArchive = t.find((x) => x.surface === "archive-class")!;
  assert.equal(cptArchive.url, "/?post_type=class");
  // single is derived by navigation (no known slug/id up front)
  const single = t.find((x) => x.surface === "single")!;
  assert.ok(single.derive && !single.url);
});

test("previewTargets without custom post types still covers the core surfaces", () => {
  const surfaces = previewTargets([]).map((x) => x.surface);
  assert.ok(surfaces.includes("front-page"));
  assert.ok(surfaces.includes("single"));
  assert.ok(!surfaces.some((s) => s.startsWith("archive-")));
  assert.ok(!surfaces.some((s) => s.startsWith("single-")));
});

test("mobile front-page target uses the mobile viewport", () => {
  const m = previewTargets([]).find((x) => x.surface === "front-page (mobile)")!;
  assert.equal(m.viewport.label, "mobile");
  assert.ok(m.viewport.width < 500);
});
