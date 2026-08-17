import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAuditCss, type LayoutFix } from "./audit";

const fix = (selector: string, kind: LayoutFix["kind"], detail = `${kind} on ${selector}`): LayoutFix => ({
  selector,
  kind,
  detail,
});

test("buildAuditCss returns empty string when there are no fixes", () => {
  assert.equal(buildAuditCss([]), "");
  assert.equal(buildAuditCss([{ surface: "front-page", fixes: [] }]), "");
});

test("buildAuditCss dedupes the same selector+kind seen on multiple surfaces", () => {
  const css = buildAuditCss([
    { surface: "front-page", fixes: [fix(".viewport-frame", "out-of-flow")] },
    { surface: "page", fixes: [fix(".viewport-frame", "out-of-flow")] },
  ]);
  // only one rule emitted
  const occurrences = css.split(".viewport-frame{position:static !important;}").length - 1;
  assert.equal(occurrences, 1);
  // both surfaces credited in the comment
  assert.match(css, /front-page, page/);
});

test("buildAuditCss keeps distinct selectors and distinct kinds separate", () => {
  const css = buildAuditCss([
    {
      surface: "front-page",
      fixes: [fix(".viewport-frame", "out-of-flow"), fix("#site-content", "overlap"), fix(".hero", "void")],
    },
  ]);
  assert.match(css, /\.viewport-frame\{position:static/);
  assert.match(css, /#site-content\{position:static/);
  assert.match(css, /\.hero\{min-height:0/);
});

// The audit result comes from a page running LLM-generated theme code — the
// page must not be able to author bytes that reach style.css.
test("buildAuditCss derives the CSS from the kind — the page cannot author rules", () => {
  const css = buildAuditCss([{ surface: "front-page", fixes: [fix("div.hero", "void")] }]);
  assert.match(css, /div\.hero\{min-height:0 !important;height:auto !important;\}/);
});

test("buildAuditCss drops fixes whose selector is not the audit's own grammar", () => {
  const css = buildAuditCss([
    { surface: "front-page", fixes: [fix("body{}</style><script>alert(1)</script>", "void")] },
  ]);
  assert.equal(css, "");
});

test("buildAuditCss neutralizes comment breakout in the detail text", () => {
  const css = buildAuditCss([
    { surface: "front-page", fixes: [fix(".hero", "void", "x */ .evil{display:none} /*")] },
  ]);
  assert.doesNotMatch(css, /\*\/ \.evil/);
});

test("buildAuditCss skips rules already present in the existing stylesheet", () => {
  const first = buildAuditCss([{ surface: "front-page", fixes: [fix(".hero", "void")] }]);
  const again = buildAuditCss([{ surface: "front-page", fixes: [fix(".hero", "void")] }], first);
  assert.equal(again, "");
});
