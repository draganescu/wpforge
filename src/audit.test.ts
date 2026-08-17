import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAuditCss, type LayoutFix } from "./audit";

const fix = (selector: string, kind: LayoutFix["kind"], css: string): LayoutFix => ({
  selector,
  kind,
  detail: `${kind} on ${selector}`,
  css,
});

test("buildAuditCss returns empty string when there are no fixes", () => {
  assert.equal(buildAuditCss([]), "");
  assert.equal(buildAuditCss([{ surface: "front-page", fixes: [] }]), "");
});

test("buildAuditCss dedupes the same selector+kind seen on multiple surfaces", () => {
  const css = buildAuditCss([
    { surface: "front-page", fixes: [fix(".viewport-frame", "out-of-flow", ".viewport-frame{position:static !important;}")] },
    { surface: "page", fixes: [fix(".viewport-frame", "out-of-flow", ".viewport-frame{position:static !important;}")] },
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
      fixes: [
        fix(".viewport-frame", "out-of-flow", ".viewport-frame{position:static !important;}"),
        fix("#site-content", "overlap", "#site-content{position:static !important;}"),
        fix(".hero", "void", ".hero{min-height:0 !important;height:auto !important;}"),
      ],
    },
  ]);
  assert.match(css, /\.viewport-frame\{position:static/);
  assert.match(css, /#site-content\{position:static/);
  assert.match(css, /\.hero\{min-height:0/);
});
