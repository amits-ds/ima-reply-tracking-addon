// Reading an ima-cube-1 file (docs/ANALYTICS_BUILD_PLAN.md, "Shared contract 2"): finding cells, summing their per-day
// counts and Kaplan-Meier at daily resolution. No DOM here, so dashboard/test/cube.test.js runs it under Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Cube = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const FORMAT = 'ima-cube-1';
  const CLOCKS = ['substantive', 'helpful', 'any'];
  const UNITS = ['cal', 'work'];
  const key = (c) => [c.slice, c.topic ?? '', c.stage ?? '', c.position ?? '', c.verified ? 1 : 0].join('|');

  // A file the site can draw from: right format, at least one visible cell. Anything else = "collecting data".
  function usable(cube) {
    return !!cube && cube.format === FORMAT && Array.isArray(cube.cells) && cube.cells.some((c) => c && !c.hidden && c.n > 0);
  }

  function index(cube) {
    const m = new Map();
    for (const c of cube.cells) m.set(key(c), c);
    return (q) => m.get(key(q));    // undefined = no inquiries in that combination (cells are sparse)
  }

  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const add = (a, b) => a.map((x, i) => x + (b[i] || 0));

  // Sum the additive per-day counts (ev, cens) of several visible cells, per clock and unit.
  function sumClocks(cells) {
    const out = {};
    for (const k of CLOCKS) {
      out[k] = {};
      for (const u of UNITS) {
        let ev = null, cens = null;
        for (const c of cells) {
          const s = c.clocks && c.clocks[k] && c.clocks[k][u];
          if (!s) continue;
          ev = ev ? add(ev, s.ev) : s.ev.slice();
          cens = cens ? add(cens, s.cens) : s.cens.slice();
        }
        out[k][u] = ev ? { ev, cens } : null;
      }
    }
    return out;
  }

  // Kaplan-Meier from day buckets. Bucket d holds the inquiries whose time is in [d, d+1) days (the last bucket also holds
  // everything later). Within a bucket events come before censorings (the usual convention). S[t] = share still waiting at
  // time t, for t = 0..horizon: it uses buckets 0..t-1, so a reply on day 3.7 counts as answered by day 4 (rounded up).
  function km(ev, cens) {
    const horizon = ev.length - 1;
    let atRisk = sum(ev) + sum(cens), s = 1;
    const S = [1], risk = [];
    for (let d = 0; d < horizon; d++) {
      risk.push(atRisk);
      if (atRisk > 0 && ev[d]) s *= 1 - ev[d] / atRisk;
      atRisk -= ev[d] + cens[d];
      S.push(s);
    }
    return { S, risk, n: sum(ev) + sum(cens) };
  }
  const at = (curve, t) => curve.S[Math.max(0, Math.min(curve.S.length - 1, t))];
  // First whole day by which at most half are still waiting; null = not reached within the horizon.
  function median(curve) {
    for (let t = 1; t < curve.S.length; t++) if (curve.S[t] <= 0.5) return t;
    return null;
  }

  // Everything the page draws for one visible cell; null when the cell is hidden or absent.
  function stats(cell) {
    if (!cell || cell.hidden || !(cell.n > 0)) return null;
    const clocks = sumClocks([cell]);
    const curves = {};
    for (const k of CLOCKS) {
      curves[k] = {};
      for (const u of UNITS) curves[k][u] = clocks[k][u] ? km(clocks[k][u].ev, clocks[k][u].cens) : null;
    }
    const sub = curves.substantive.cal, subW = curves.substantive.work;
    return {
      n: cell.n, members: cell.members, curves,
      med: sub ? median(sub) : null, medW: subW ? median(subW) : null,
      p14: sub ? 1 - at(sub, 14) : null, p30: sub ? at(sub, 30) : null,
      outcome: cell.outcome || {}, chase: cell.chase || [0, 0, 0, 0],
      chaseAvg: cell.n ? (cell.chaseSum || 0) / cell.n : 0,
      answeredBy: cell.answeredBy || {}, coverage: cell.coverage || null,
    };
  }

  return { FORMAT, CLOCKS, UNITS, usable, index, sumClocks, km, at, median, stats };
});
