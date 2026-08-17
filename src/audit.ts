// Deterministic layout audit. Structural correctness is a COMPUTED fact, not a
// picture — so we measure it in the headless browser (page.evaluate, no LLM)
// instead of asking a vision model to spot it. Each defect carries the exact
// offending selector and a deterministic CSS override, so the structural class
// of bugs (out-of-flow content, overlap, dead scroll, overflow, empty voids) is
// fixed without a model. Contrast is reported (color is judgment) and handed to
// the vision fixer.

export interface LayoutFix {
  kind: "out-of-flow" | "overlap" | "overflow-x" | "void" | "grid-underfill";
  selector: string;
  detail: string;
}

export interface LayoutReport {
  kind: "contrast" | "empty-main" | "no-scroll" | "php-error";
  selector: string;
  detail: string;
}

export interface AuditResult {
  fixes: LayoutFix[];
  reports: LayoutReport[];
  /** set when the in-page audit crashed — a degraded audit, NOT a clean pass */
  error?: string;
}

// Runs entirely in the page. Returns {fixes, reports}. Bounded loops, wrapped in
// try/catch so a weird page never breaks the audit.
const AUDIT_JS = `(() => {
  try {
    var fixes = [], reports = [];
    var vw = window.innerWidth, vh = window.innerHeight;
    var seen = {};

    function sel(el){
      if(!el || el===document.body) return 'body';
      if(el.id) return '#'+CSS.escape(el.id);
      var c = Array.prototype.filter.call(el.classList, function(x){return x && !/^(is-visible|toggled-on)$/.test(x);});
      if(c.length) return el.tagName.toLowerCase()+'.'+CSS.escape(c[0]);
      return el.tagName.toLowerCase();
    }
    function push(arr, key, obj){ if(seen[key]) return; seen[key]=1; arr.push(obj); }

    var header = document.querySelector('.site-header, header.site-header, header');
    var footer = document.querySelector('.site-footer, footer.site-footer, footer');
    var main = document.querySelector('main, .site-content, [role=main]') || document.body;

    // ── Out-of-flow content: a content wrapper/section pinned with fixed/sticky
    // (except the header) pulls itself out of flow — the footer then renders
    // under it and the page can't scroll. Restore normal flow.
    var candidates = [main].concat(Array.prototype.slice.call(main.querySelectorAll('div,section,article,header,aside'), 0, 300));
    for (var i=0; i<candidates.length; i++){
      var el = candidates[i];
      if (el === header || (header && (header.contains(el) || el.contains(header)))) continue;
      var cs = getComputedStyle(el);
      if (cs.position === 'fixed' || cs.position === 'sticky') {
        var r = el.getBoundingClientRect();
        if (r.height > vh * 0.25 || r.width > vw * 0.6) {
          var s = sel(el);
          push(fixes, 'flow:'+s, { kind:'out-of-flow', selector:s,
            detail:'content element is position:'+cs.position+' ('+Math.round(r.width)+'x'+Math.round(r.height)+') — out of flow' });
        }
      }
    }

    // ── Horizontal overflow: something is wider than the viewport. The
    // foundation's overflow-x:clip clamps scrollWidth to the viewport, so the
    // document-level gate would never fire — measure element rects directly
    // (rects are unaffected by clip; clipped content is invisible, not fixed).
    var widest = null, widestRight = vw + 2;
    var all = document.querySelectorAll('body *');
    for (var j=0; j<all.length && j<2000; j++){
      var b = all[j].getBoundingClientRect();
      if (b.width <= vw + 2) continue;
      if (b.right > widestRight){ widestRight = b.right; widest = all[j]; }
    }
    if (widest){
      var ws = sel(widest);
      push(fixes, 'ovf:'+ws, { kind:'overflow-x', selector:ws,
        detail:'element ('+Math.round(widest.getBoundingClientRect().width)+'px) exceeds the '+vw+'px viewport — content clipped or sideways scroll' });
    }

    // ── Landmark overlap: the footer sits on top of the main content.
    if (footer && main && main !== document.body){
      var fr = footer.getBoundingClientRect(), mr = main.getBoundingClientRect();
      var overlap = Math.min(fr.bottom, mr.bottom) - Math.max(fr.top, mr.top);
      if (overlap > 40 && fr.top < mr.bottom - 40){
        var ms = sel(main);
        push(fixes, 'lap:'+ms, { kind:'overlap', selector:ms,
          detail:'footer overlaps the main content by ~'+Math.round(overlap)+'px' });
      }
    }

    // ── Dead scroll: content visually extends well past the scrollable height
    // (a symptom of out-of-flow content). Report; the flow fix above resolves it.
    var contentBottom = 0;
    var kids = main.children;
    for (var k=0; k<kids.length; k++){
      if (kids[k].tagName === 'SCRIPT') continue;
      var kb = kids[k].getBoundingClientRect();
      contentBottom = Math.max(contentBottom, kb.bottom + window.scrollY);
    }
    if (contentBottom > document.documentElement.scrollHeight + 60){
      push(reports, 'scroll', { kind:'no-scroll', selector: sel(main),
        detail:'content extends to '+Math.round(contentBottom)+'px but the document is only '+document.documentElement.scrollHeight+'px tall — scrolling is broken (out-of-flow content)' });
    }

    // ── Tall empty voids: a section far taller than its (near-absent) content.
    var sections = Array.prototype.slice.call(main.querySelectorAll(':scope > *, :scope > * > *'), 0, 60);
    for (var m2=0; m2<sections.length; m2++){
      var se = sections[m2];
      if (/^(SCRIPT|STYLE|BR)$/.test(se.tagName)) continue;
      var sr = se.getBoundingClientRect();
      if (sr.height < vh * 0.6) continue;
      var txt = (se.textContent||'').replace(/\\s+/g,' ').trim().length;
      var media = se.querySelector('img,video,svg,canvas,iframe,.placeholder');
      // A CSS background image is media too — a full-bleed hero with a short
      // headline is intentional, not an empty band. Check the section and a
      // bounded set of descendants.
      var hasBg = false;
      var bgEls = [se].concat(Array.prototype.slice.call(se.querySelectorAll('*'), 0, 30));
      for (var b2=0; b2<bgEls.length; b2++){
        if (getComputedStyle(bgEls[b2]).backgroundImage !== 'none'){ hasBg = true; break; }
      }
      if (txt < 60 && !media && !hasBg){
        var vs = sel(se);
        push(fixes, 'void:'+vs, { kind:'void', selector:vs,
          detail:'section is '+Math.round(sr.height)+'px tall but holds only '+txt+' chars and no media — an empty band' });
      }
    }

    // ── Underfilled grid: a full-width grid whose content is jammed into a
    // subset of its columns, leaving large empty tracks (content squished to
    // one side). Make the mis-placed child span the full row so it fills and
    // centers as intended. The classic "design invented an N-column grid but
    // the template dropped a single wrapper into column 1" bug.
    var grids = Array.prototype.slice.call(document.querySelectorAll('section, article, div, main'), 0, 600);
    for (var g = 0; g < grids.length; g++) {
      var gp = grids[g];
      var gcs = getComputedStyle(gp);
      if (gcs.display !== 'grid' && gcs.display !== 'inline-grid') continue;
      var gpr = gp.getBoundingClientRect();
      if (gpr.width < vw * 0.6) continue; // only near-full-width grids
      // Strip named grid lines ("[full-start]") before counting — they are not
      // tracks, and counting them makes a named single-track grid look multi-track.
      var tracks = gcs.gridTemplateColumns.replace(/\\[[^\\]]*\\]/g, ' ').split(/\\s+/).filter(function (x) { return x; }).length;
      if (tracks < 2) continue;
      var gkids = Array.prototype.filter.call(gp.children, function (c) {
        return !/SCRIPT|STYLE/.test(c.tagName) && c.getBoundingClientRect().height > 4;
      });
      if (!gkids.length) continue;
      var minL = Infinity, maxR = -Infinity;
      for (var gk = 0; gk < gkids.length; gk++) {
        var kr0 = gkids[gk].getBoundingClientRect();
        if (kr0.left < minL) minL = kr0.left;
        if (kr0.right > maxR) maxR = kr0.right;
      }
      // Fire only on the actual bug shape: content fills <60% of the grid AND
      // sits visibly off-center (jammed to one side). Centered content in a
      // 1fr/minmax/1fr prose grid is intentional — leave it alone.
      var contentCenter = (minL + maxR) / 2;
      var gridCenter = gpr.left + gpr.width / 2;
      var offCenter = Math.abs(contentCenter - gridCenter) > gpr.width * 0.1;
      if (maxR - minL < gpr.width * 0.6 && offCenter) {
        for (var gk2 = 0; gk2 < gkids.length && gk2 < 3; gk2++) {
          var ge = gkids[gk2];
          var gsx = sel(ge);
          push(fixes, 'grid:' + gsx, { kind: 'grid-underfill', selector: gsx,
            detail: 'sits in one column of a ' + tracks + '-track grid (' + Math.round(ge.getBoundingClientRect().width) + 'px of ' + Math.round(gpr.width) + 'px) — content jammed to one side' });
        }
      }
    }

    // ── Contrast on solid backgrounds (reported — color is a judgment call).
    function lum(c){
      var m = c.match(/rgba?\\(([^)]+)\\)/); if(!m) return null;
      var p = m[1].split(',').map(function(x){return parseFloat(x);});
      if (p.length>=4 && p[3] < 0.95) return null; // not solid
      var a = p.slice(0,3).map(function(v){ v/=255; return v<=0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055,2.4); });
      return 0.2126*a[0]+0.7152*a[1]+0.0722*a[2];
    }
    function bgOf(el){
      var e = el;
      while (e && e !== document.documentElement){
        var b = getComputedStyle(e).backgroundColor;
        var L = lum(b);
        if (L !== null && !/rgba?\\([^)]*,\\s*0\\)/.test(b)) return L;
        e = e.parentElement;
      }
      return lum(getComputedStyle(document.body).backgroundColor);
    }
    var texts = document.querySelectorAll('p,li,a,span,h1,h2,h3,h4,h5,h6,button,label,small,figcaption');
    var contrastCount = 0;
    for (var t=0; t<texts.length && t<600 && contrastCount<12; t++){
      var te = texts[t];
      if (!(te.textContent||'').trim()) continue;
      var r2 = te.getBoundingClientRect();
      if (r2.width < 4 || r2.height < 4) continue;
      var fg = lum(getComputedStyle(te).color);
      var bg = bgOf(te);
      if (fg === null || bg === null) continue;
      var ratio = (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05);
      if (ratio < 4.5){
        var ts = sel(te);
        push(reports, 'contrast:'+ts, { kind:'contrast', selector:ts,
          detail:'text "'+(te.textContent||'').trim().slice(0,30)+'" contrast '+ratio.toFixed(2)+':1 (below 4.5:1 AA)' });
        contrastCount++;
      }
    }

    // ── Empty main (a content/template problem — reported, not auto-fixable).
    if ((main.textContent||'').replace(/\\s+/g,' ').trim().length < 120){
      push(reports, 'empty-main', { kind:'empty-main', selector: sel(main),
        detail:'the main content region has almost no text — the template may be rendering empty' });
    }

    return { fixes: fixes, reports: reports };
  } catch (e) {
    // A crashed audit is NOT a clean pass — say so.
    return { fixes: [], reports: [], error: String((e && e.message) || e) };
  }
})()`;

type EvalPage = { evaluate: (fn: unknown, ...args: unknown[]) => Promise<unknown> };

/** The audit result crosses a trust boundary: it is computed inside a page
 *  running LLM-generated theme code. Everything is validated/sanitized here on
 *  the Node side, and the fix CSS is DERIVED from the (whitelisted) kind — the
 *  page never gets to author bytes that reach style.css. */
const MAX_ITEMS = 40;
const MAX_DETAIL = 200;

/** sel() in AUDIT_JS emits body | #id | tag.class | tag (we also accept a bare
 *  .class) — nothing else gets near style.css. */
const SELECTOR_RE = /^(body|#[\w\\-]+|[a-z][a-z0-9]*(\.[\w\\-]+)?|\.[\w\\-]+)$/i;

const KIND_CSS: Record<LayoutFix["kind"], string> = {
  "out-of-flow": "{position:static !important;}",
  overlap: "{position:static !important;}",
  "overflow-x": "{max-width:100% !important;overflow-wrap:break-word;}",
  void: "{min-height:0 !important;height:auto !important;}",
  "grid-underfill": "{grid-column:1 / -1 !important;}",
};
const REPORT_KINDS = new Set(["contrast", "empty-main", "no-scroll", "php-error"]);

const cleanDetail = (d: unknown): string =>
  String(d ?? "")
    .replace(/[\x00-\x1f\x7f]/g, " ") // no terminal-escape or comment games
    .replace(/\*\//g, "* /")
    .slice(0, MAX_DETAIL);

/** Run the audit on the currently-loaded page. */
export async function runAudit(page: EvalPage): Promise<AuditResult> {
  const r = (await page.evaluate(AUDIT_JS)) as AuditResult | null;
  if (!r || !Array.isArray(r.fixes) || !Array.isArray(r.reports)) {
    return { fixes: [], reports: [], error: "audit returned no usable result" };
  }
  const fixes = r.fixes
    .slice(0, MAX_ITEMS)
    .filter((f) => f && f.kind in KIND_CSS && SELECTOR_RE.test(String(f.selector)))
    .map((f) => ({ kind: f.kind, selector: String(f.selector), detail: cleanDetail(f.detail) }));
  const reports = r.reports
    .slice(0, MAX_ITEMS)
    .filter((p) => p && REPORT_KINDS.has(String(p.kind)))
    .map((p) => ({ kind: p.kind, selector: String(p.selector).slice(0, 100), detail: cleanDetail(p.detail) }));
  return { fixes, reports, ...(r.error ? { error: cleanDetail(r.error) } : {}) };
}

/** Merge deterministic fixes from several surfaces into one CSS override block,
 *  deduped by selector+kind. Rules already present in `existingCss` (a previous
 *  audit pass) are skipped so repeated runs never re-append the same fix.
 *  Returns "" when there's nothing (new) to fix. */
export function buildAuditCss(fixesBySurface: { surface: string; fixes: LayoutFix[] }[], existingCss = ""): string {
  const byRule = new Map<string, { css: string; where: Set<string>; detail: string }>();
  for (const { surface, fixes } of fixesBySurface) {
    for (const f of fixes) {
      if (!(f.kind in KIND_CSS) || !SELECTOR_RE.test(f.selector)) continue;
      const css = `${f.selector}${KIND_CSS[f.kind]}`;
      if (existingCss.includes(css)) continue;
      const key = `${f.selector}::${f.kind}`;
      const entry = byRule.get(key) ?? { css, where: new Set<string>(), detail: cleanDetail(f.detail) };
      entry.where.add(surface);
      byRule.set(key, entry);
    }
  }
  if (!byRule.size) return "";
  const lines = [...byRule.values()].map(
    (e) => `/* ${[...e.where].join(", ")}: ${e.detail} */\n${e.css}`
  );
  return `\n/* wpforge layout audit: deterministic structural fixes */\n${lines.join("\n")}\n`;
}
