// Portfolio analytics shared by the phone app and the PC app (the PC copies this file to
// static/analytics.js). Pure calculations: no network, no storage. Exposed as globalThis.Analytics.
//
// Price series are always ascending arrays of [isoDate, price].
(function (g) {
  "use strict";
  const A = {};
  const DAY = 864e5;
  const iso = (t) => new Date(t).toISOString().slice(0, 10);
  const parse = (d) => Date.parse(d + "T00:00:00Z");
  const addDays = (d, n) => iso(parse(d) + n * DAY);
  const minusYears = (d, y, m = 0) => {
    let [Y, M, D] = d.split("-").map(Number); M -= m; Y -= y;
    while (M <= 0) { M += 12; Y--; }
    const t = new Date(Date.UTC(Y, M - 1, D)); if (t.getUTCMonth() !== M - 1) t.setUTCDate(0);
    return iso(t);
  };
  A.minusYears = minusYears;
  A.addDays = addDays;
  A.RISK_FREE = 0.065;  // ~ Indian T-bill / FD rate, for the Sharpe ratio
  /** Indices, tracked through Direct-Growth index funds (AMFI codes; dividends included) */
  A.INDEX = {
    nifty50: ["Nifty 50", ["120716"]], nifty100: ["Nifty 100", ["147666"]], nifty500: ["Nifty 500", ["147625"]],
    midcap150: ["Nifty Midcap 150", ["147622"]], smallcap250: ["Nifty Smallcap 250", ["147623"]],
    largemidcap250: ["Nifty LargeMidcap 250", ["147666", "147622"]], microcap250: ["Nifty Microcap 250", ["151814"]],
    it: ["Nifty IT", ["148408"]], infra: ["Nifty Infrastructure", ["140102"]],
  };
  /** Extends a series back in time with another one's movements (e.g. Nifty 500 index funds only
   *  exist since 2019: before that, the Nifty 50's ups and downs stand in), scaled to join smoothly. */
  A.splice = function (s, older) {
    if (!s || !s.length || !older || !older.length || older[0][0] >= s[0][0]) return s;
    const k = s[0][1] / A.on(older, s[0][0]);
    if (!isFinite(k)) return s;
    return older.filter((p) => p[0] < s[0][0]).map(([d, v]) => [d, v * k]).concat(s);
  };
  /** Equal-weight blend of several series (e.g. LargeMidcap 250 = ½ Nifty 100 + ½ Midcap 150) */
  A.mix = function (list) {
    list = list.filter((s) => s && s.length);
    if (list.length < 2) return list[0] || [];
    const start = list.reduce((m, s) => (s[0][0] > m ? s[0][0] : m), "");
    const base = list.map((s) => A.on(s, start));
    return list[0].filter((p) => p[0] >= start).map(([d]) => [d, (100 * list.reduce((t, s, i) => t + A.on(s, d) / base[i], 0)) / list.length]);
  };

  /** price on or before a date (binary search); null if the series starts later */
  A.on = function (s, d) {
    let lo = 0, hi = s.length - 1, idx = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (s[m][0] <= d) { idx = m; lo = m + 1; } else hi = m - 1; }
    return idx < 0 ? null : s[idx][1];
  };

  // ------------------------------------------------------------ XIRR
  /** flows [[iso, amount]] (money in = negative, money out / today's value = positive) -> annual rate */
  A.xirr = function (flows) {
    flows = flows.filter((f) => Math.abs(f[1]) > 1e-9).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    if (flows.length < 2 || !flows.some((f) => f[1] < 0) || !flows.some((f) => f[1] > 0)) return null;
    const t0 = parse(flows[0][0]);
    const ys = flows.map((f) => (parse(f[0]) - t0) / (365 * DAY));
    const npv = (r) => flows.reduce((s, f, i) => s + f[1] / Math.pow(1 + r, ys[i]), 0);
    const d = (r) => flows.reduce((s, f, i) => s - (ys[i] * f[1]) / Math.pow(1 + r, ys[i] + 1), 0);
    let r = 0.1;
    for (let i = 0; i < 60; i++) {
      const v = npv(r), dv = d(r);
      if (!isFinite(v) || !isFinite(dv) || dv === 0) break;
      const nr = r - v / dv;
      if (!isFinite(nr) || nr <= -0.9999) break;
      if (Math.abs(nr - r) < 1e-9) return nr;
      r = nr;
    }
    let lo = -0.9999, hi = 10, flo = npv(lo), fhi = npv(hi);  // bisection fallback
    if (!(flo * fhi < 0)) return null;
    for (let i = 0; i < 200; i++) {
      const m = (lo + hi) / 2, fm = npv(m);
      if (Math.abs(fm) < 1e-7) return m;
      if (flo * fm < 0) { hi = m; fhi = fm; } else { lo = m; flo = fm; }
    }
    return (lo + hi) / 2;
  };

  /** money in/out of a set of holdings: [[iso, amount]] with buys negative */
  A.flows = function (holdings) {
    const out = [];
    for (const h of holdings) for (const t of h.transactions || []) out.push([t.date, (t.type === "SELL" ? 1 : -1) * t.units * t.price]);
    return out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  };

  // ------------------------------------------------------------ You vs index
  /** Replays every rupee you put in / took out on the same dates into an index fund.
   *  holdings: with .transactions and .value; idx: index series; today: iso */
  A.vsIndex = function (holdings, idx, today) {
    const flows = A.flows(holdings);
    if (!flows.length || !idx || !idx.length) return null;
    let units = 0, early = 0;
    for (const [d, amt] of flows) {
      let nav = A.on(idx, d);
      if (nav == null) { nav = idx[0][1]; early++; }  // before the index fund existed: its first NAV
      units = Math.max(0, units - amt / nav);         // amt < 0 = buy -> units go up
    }
    const value = holdings.reduce((s, h) => s + (h.units > 1e-9 ? h.value || 0 : 0), 0);
    const idxNow = idx[idx.length - 1][1], idxValue = units * idxNow;
    const invested = -flows.filter((f) => f[1] < 0).reduce((s, f) => s + f[1], 0);
    const withdrawn = flows.filter((f) => f[1] > 0).reduce((s, f) => s + f[1], 0);
    return {
      invested, withdrawn, value, idxValue, early, idxSince: idx[0][0], first: flows[0][0],
      xirr: A.xirr([...flows, [today, value]]),
      idxXirr: A.xirr([...flows, [today, idxValue]]),
    };
  };

  // ------------------------------------------------------------ Gain contribution
  /** Money made by each holding: overall (start = null) or since a date (needs prices at that date:
   *  startPrice(h) -> price or null). Returns rows sorted by contribution, biggest first. */
  A.contribution = function (holdings, start, startPrice) {
    const rows = holdings.map((h) => {
      const ts = [...(h.transactions || [])].sort((a, b) => (a.date < b.date ? -1 : 1));
      let u0 = 0, inP = 0, outP = 0;
      for (const t of ts) {
        const amt = t.units * t.price;
        if (start && t.date < start) { u0 += t.type === "SELL" ? -t.units : t.units; continue; }
        if (t.type === "SELL") outP += amt; else inP += amt;
      }
      let v0 = 0;
      if (start && u0 > 1e-9) { const p = startPrice(h); if (p == null) return null; v0 = u0 * p; }
      const v1 = h.units > 1e-9 ? h.value || 0 : 0;
      return { id: h.id, name: h.name, kind: h.kind, gain: v1 - v0 + outP - inP, start: v0, end: v1, added: inP - outP };
    }).filter(Boolean).filter((r) => Math.abs(r.gain) > 0.5 || r.end > 0);
    const total = rows.reduce((s, r) => s + r.gain, 0), pos = rows.filter((r) => r.gain > 0).reduce((s, r) => s + r.gain, 0);
    rows.sort((a, b) => b.gain - a.gain);
    rows.forEach((r) => { r.share = total ? r.gain / total : null; });
    const top5 = rows.slice(0, 5).reduce((s, r) => s + Math.max(0, r.gain), 0);
    return { rows, total, top5Share: pos ? top5 / pos : null };
  };

  // ------------------------------------------------------------ sampling, risk, rolling returns
  /** Sample dates going back from `end`: weekly ("W") or month-ends ("M") */
  A.sampleDates = function (end, start, freq) {
    const out = [];
    if (freq === "M") {
      let [y, m] = end.split("-").map(Number);
      out.push(end);
      for (;;) { const d = iso(Date.UTC(y, m - 1, 0)); if (d < start) break; out.push(d); m--; if (m === 0) { m = 12; y--; } }
    } else {
      for (let t = parse(end); iso(t) >= start; t -= 7 * DAY) out.push(iso(t));
    }
    return out.reverse();
  };
  const returnsOn = (s, dates) => {
    const p = dates.map((d) => A.on(s, d)), r = [];
    for (let i = 1; i < p.length; i++) r.push(p[i] != null && p[i - 1] != null && p[i - 1] > 0 ? p[i] / p[i - 1] - 1 : null);
    return r;
  };
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const stdev = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };

  /** Risk over the last `years` years of a series, against a benchmark series.
   *  freq "W" (weekly, exact data) or "M" (month-end data). */
  A.risk = function (s, bench, end, years = 3, freq = "W") {
    if (!s || s.length < 2) return null;
    const start = minusYears(end, years);
    if (s[0][0] > addDays(start, 10)) return null;  // not enough history
    const dates = A.sampleDates(end, start, freq), per = freq === "M" ? 12 : 52;
    const r = returnsOn(s, dates), b = bench ? returnsOn(bench, dates) : [];
    const ok = r.filter((x) => x != null);
    if (ok.length < per / 2) return null;
    const vol = stdev(ok) * Math.sqrt(per);
    let peak = -Infinity, dd = 0, v = 1;
    for (const x of r) { if (x == null) continue; v *= 1 + x; peak = Math.max(peak, v); dd = Math.min(dd, v / peak - 1); }
    const p0 = A.on(s, start) ?? A.on(s, dates[0]), p1 = A.on(s, end);
    const cagr = p0 && p1 ? (p1 / p0) ** (1 / years) - 1 : null;
    let beta = null;
    const pairs = r.map((x, i) => [x, b[i]]).filter(([x, y]) => x != null && y != null);
    if (pairs.length > per / 2) {
      const mx = mean(pairs.map((p) => p[0])), my = mean(pairs.map((p) => p[1]));
      const cov = pairs.reduce((s2, [x, y]) => s2 + (x - mx) * (y - my), 0), varb = pairs.reduce((s2, [, y]) => s2 + (y - my) ** 2, 0);
      beta = varb ? cov / varb : null;
    }
    return { vol, maxDD: dd, cagr, sharpe: cagr != null && vol ? (cagr - A.RISK_FREE) / vol : null, beta };
  };

  /** Series of a portfolio holding today's mix (weights by current value), for portfolio-level risk */
  A.blend = function (items, end, years = 3, freq = "W") {
    // items: [{w, s}] — returns a synthetic ascending series starting at 100
    const start = minusYears(end, years), dates = A.sampleDates(end, start, freq);
    const rs = items.map((it) => ({ w: it.w, r: returnsOn(it.s, dates) }));
    const out = [[dates[0], 100]];
    let v = 100;
    for (let i = 0; i < dates.length - 1; i++) {
      let sw = 0, sr = 0;
      for (const it of rs) if (it.r[i] != null) { sw += it.w; sr += it.w * it.r[i]; }
      v *= 1 + (sw ? sr / sw : 0);
      out.push([dates[i + 1], v]);
    }
    return out;
  };

  /** Rolling `years`-year returns over the whole history, sampled weekly (or monthly):
   *  how often the fund beat the benchmark over every such window. */
  A.rolling = function (s, bench, years = 3, freq = "W") {
    if (!s || !bench || s.length < 2) return null;
    const first = s[0][0] > bench[0][0] ? s[0][0] : bench[0][0];
    const end = s[s.length - 1][0], startEnd = minusYears(end, 0, 0);
    const firstEnd = addDays(minusYears(first, -years), 0);  // first window end
    if (firstEnd > startEnd) return null;
    const ends = A.sampleDates(end, firstEnd, freq);
    const f = [], x = [];
    for (const e of ends) {
      const st = minusYears(e, years);
      const a0 = A.on(s, st), a1 = A.on(s, e), b0 = A.on(bench, st), b1 = A.on(bench, e);
      if (!a0 || !a1 || !b0 || !b1) continue;
      const fr = (a1 / a0) ** (1 / years) - 1, br = (b1 / b0) ** (1 / years) - 1;
      f.push(fr); x.push(fr - br);
    }
    if (!f.length) return null;
    return { n: f.length, beat: x.filter((v) => v > 0).length / x.length, avg: mean(f), min: Math.min(...f), max: Math.max(...f),
      avgExcess: mean(x), since: first };
  };

  // ------------------------------------------------------------ duplicates
  /** Pairs of funds whose weekly returns move together (correlation ≥ threshold) over the last 3 years */
  A.duplicates = function (items, end, threshold = 0.95, years = 3) {
    // items: [{id, name, s, category}]
    const start = minusYears(end, years), dates = A.sampleDates(end, start, "W");
    const R = items.map((it) => ({ ...it, r: returnsOn(it.s, dates) }));
    const corr = (a, b) => {
      const p = a.r.map((x, i) => [x, b.r[i]]).filter(([x, y]) => x != null && y != null);
      if (p.length < 26) return null;
      const mx = mean(p.map((q) => q[0])), my = mean(p.map((q) => q[1]));
      let c = 0, vx = 0, vy = 0;
      for (const [x, y] of p) { c += (x - mx) * (y - my); vx += (x - mx) ** 2; vy += (y - my) ** 2; }
      return vx && vy ? c / Math.sqrt(vx * vy) : null;
    };
    const pairs = [];
    for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) {
      const c = corr(R[i], R[j]);
      if (c != null && c >= threshold) pairs.push({ a: R[i].id, b: R[j].id, an: R[i].name, bn: R[j].name, corr: c });
    }
    pairs.sort((p, q) => q.corr - p.corr);
    // groups: funds linked by any high-correlation pair
    const parent = new Map(items.map((it) => [it.id, it.id]));
    const find = (x) => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x))), parent.get(x)));
    pairs.forEach((p) => parent.set(find(p.a), find(p.b)));
    const groups = new Map();
    items.forEach((it) => { const r = find(it.id); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(it.id); });
    return { pairs, groups: [...groups.values()].filter((g2) => g2.length > 1) };
  };

  // ------------------------------------------------------------ target mix & rebalancing
  /** buckets: [{key, value, target (fraction)}]; newMoney: amount to invest. Suggests where to put it
   *  so the mix moves toward the targets without selling anything. */
  A.rebalance = function (buckets, newMoney) {
    const total = buckets.reduce((s, b) => s + b.value, 0), after = total + (newMoney || 0);
    const tsum = buckets.reduce((s, b) => s + (b.target || 0), 0) || 1;
    const rows = buckets.map((b) => {
      const t = (b.target || 0) / tsum;
      return { ...b, t, pct: total ? b.value / total : 0, drift: (total ? b.value / total : 0) - t, need: Math.max(0, after * t - b.value) };
    });
    const need = rows.reduce((s, r) => s + r.need, 0);
    rows.forEach((r) => { r.add = !newMoney ? 0 : need > newMoney ? (r.need / need) * newMoney : r.need + (newMoney - need) * r.t; });
    rows.forEach((r) => { r.pctAfter = after ? (r.value + r.add) / after : 0; });
    return { total, rows, maxDrift: Math.max(0, ...rows.map((r) => Math.abs(r.drift))) };
  };

  // ------------------------------------------------------------ position limits
  /** rules: {stock, fund, sector, amc} as fractions of the whole portfolio (0 = off) */
  A.limits = function (holdings, rules, sectorOf, amcOf) {
    const live = holdings.filter((h) => h.units > 1e-9 && h.value > 0), total = live.reduce((s, h) => s + h.value, 0);
    if (!total) return [];
    const out = [];
    for (const h of live) {
      const p = h.value / total, lim = h.kind === "stock" ? rules.stock : rules.fund;
      if (lim && p > lim) out.push({ type: h.kind === "stock" ? "Stock" : "Fund", name: h.name, pct: p, limit: lim, excess: (p - lim) * total });
    }
    const group = (keyOf, lim, type, filter) => {
      if (!lim) return;
      const m = new Map();
      live.filter(filter).forEach((h) => { const k = keyOf(h); if (k) m.set(k, (m.get(k) || 0) + h.value); });
      m.forEach((v, k) => { if (v / total > lim) out.push({ type, name: k, pct: v / total, limit: lim, excess: v - lim * total }); });
    };
    group(sectorOf, rules.sector, "Sector", (h) => h.kind === "stock");
    group(amcOf, rules.amc, "Fund house", (h) => h.kind === "mf");
    return out.sort((a, b) => b.pct - b.limit - (a.pct - a.limit));
  };

  // ------------------------------------------------------------ goals
  /** Future value with a monthly SIP (invested at the start of each month, raised by stepUp each year) */
  A.goalFV = function (current, sip, years, rate, stepUp = 0) {
    const n = Math.round(years * 12), rm = Math.pow(1 + rate, 1 / 12) - 1;
    let v = current, s = sip;
    for (let i = 0; i < n; i++) { if (i && i % 12 === 0) s *= 1 + stepUp; v = (v + s) * (1 + rm); }
    return v;
  };
  /** Monthly SIP needed to reach target (linear in SIP, so two evaluations solve it) */
  A.goalSip = function (current, target, years, rate, stepUp = 0) {
    const base = A.goalFV(current, 0, years, rate, stepUp), per = A.goalFV(0, 1, years, rate, stepUp);
    return per > 0 ? Math.max(0, (target - base) / per) : null;
  };
  /** Rate needed to reach target with this SIP (bisection) */
  A.goalRate = function (current, sip, target, years, stepUp = 0) {
    let lo = -0.5, hi = 1;
    if (A.goalFV(current, sip, years, hi, stepUp) < target) return null;
    for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (A.goalFV(current, sip, years, m, stepUp) < target) lo = m; else hi = m; }
    return (lo + hi) / 2;
  };

  // ------------------------------------------------------------ 52-week range
  A.week52 = function (s, price, end) {
    if (!s || !s.length) return null;
    const start = minusYears(end, 1);
    const pts = s.filter((p) => p[0] >= start).map((p) => p[1]).concat(price != null ? [price] : []);
    if (!pts.length) return null;
    const hi = Math.max(...pts), lo = Math.min(...pts);
    return { high: hi, low: lo, fromHigh: price != null ? price / hi - 1 : null };
  };

  // ------------------------------------------------------------ splits & bonus issues
  /** NSE corporate-action subject -> {kind, m (unit multiplier), x, y, k} or null.
   *  Only plain equity splits and bonus shares (not bonus preference shares, debentures, …). */
  A.parseAction = function (subject) {
    const s = String(subject || "");
    let m = s.match(/Face\s*Value\s*Split.*?From\s*Rs\.?\s*([\d.]+).*?To\s*Rs\.?\s*([\d.]+)/i);
    if (m && +m[1] > +m[2] && +m[2] > 0) return { kind: "split", m: +m[1] / +m[2], label: `split ${+m[1]}→${+m[2]} face value (1 share becomes ${+m[1] / +m[2]})` };
    m = s.match(/^\s*Bonus\s*(\d+)\s*:\s*(\d+)\s*$/i);
    if (m && +m[1] > 0 && +m[2] > 0) return { kind: "bonus", m: 1 + +m[1] / +m[2], x: +m[1], y: +m[2], label: `bonus ${m[1]}:${m[2]} (${m[1]} free share${+m[1] > 1 ? "s" : ""} for every ${m[2]})` };
    return null;
  };
  /** Which splits / bonuses still need adding to a holding's transactions.
   *  h: {id, name, transactions}; actions: [{exDate (iso), subject}]; closes: split-adjusted daily closes.
   *  A split/bonus counts as "already in your data" when your purchase prices before it match the
   *  market's split-adjusted prices (many brokers' exports adjust old trades), or bonus shares are
   *  already there as a zero-price purchase. -> [{key, kind, exDate, label, updates: [{id, units, price}], adds: [{account, date, units}]}] */
  A.corpFixes = function (h, actions, closes, today, ignore = []) {
    let txns = (h.transactions || []).map((t) => ({ ...t })).sort((a, b) => (a.date < b.date ? -1 : 1));
    if (!txns.length || !closes || !closes.length) return [];
    const out = [];
    const acts = actions.map((a) => ({ ...a, p: A.parseAction(a.subject) })).filter((a) => a.p && a.exDate <= today && a.exDate > txns[0].date)
      .sort((a, b) => (a.exDate < b.exDate ? -1 : 1));
    for (const a of acts) {
      const key = `${h.symbol || h.id}@${a.exDate}`;
      if (ignore.includes(key)) continue;
      const pre = txns.filter((t) => t.date < a.exDate);
      const byAcct = {};
      pre.forEach((t) => { byAcct[t.account] = (byAcct[t.account] || 0) + (t.type === "SELL" ? -t.units : t.units); });
      if (Object.values(byAcct).every((u) => u <= 1e-9)) continue;
      // are the old purchase prices in today's split-adjusted terms already?
      const buys = pre.filter((t) => t.type === "BUY" && t.price > 0).slice(-5);
      const ratios = buys.map((t) => { const c = A.on(closes, t.date); return c ? t.price / c : null; }).filter((r) => r != null).sort((x, y) => x - y);
      if (!ratios.length) continue;  // can't tell: leave it alone
      const med = ratios[Math.floor(ratios.length / 2)];
      if (med < Math.sqrt(a.p.m)) continue;  // already adjusted
      if (a.p.kind === "bonus" && txns.some((t) => t.type === "BUY" && t.price < 0.01 * (buys[buys.length - 1]?.price || 1) && t.date >= A.addDays(a.exDate, -15) && t.date <= A.addDays(a.exDate, 90))) continue;
      if (a.p.kind === "split") {
        const updates = pre.map((t) => ({ id: t.id, units: +(t.units * a.p.m).toFixed(6), price: +(t.price / a.p.m).toFixed(6), before: { units: t.units, price: t.price } }));
        out.push({ key, kind: "split", exDate: a.exDate, label: a.p.label, updates, adds: [] });
        txns = txns.map((t) => (t.date < a.exDate ? { ...t, units: t.units * a.p.m, price: t.price / a.p.m } : t));
      } else {
        const adds = Object.entries(byAcct).filter(([, u]) => u > 1e-9).map(([account, u]) => ({ account, date: a.exDate, units: Math.floor((u * a.p.x) / a.p.y + 1e-9) })).filter((x) => x.units > 0);
        if (!adds.length) continue;
        out.push({ key, kind: "bonus", exDate: a.exDate, label: a.p.label, updates: [], adds });
        adds.forEach((x) => txns.push({ type: "BUY", date: x.date, units: x.units, price: 0, account: x.account }));
        txns.sort((p, q) => (p.date < q.date ? -1 : 1));
      }
    }
    return out;
  };

  // ------------------------------------------------------------ health score
  /** Combines the checks into a 0-100 score with the biggest fixes first.
   *  facts: {top10, limitBreaches, dupGroups, dupFunds, xirrGap, laggards, holdings, maxDrift, hasTargets} */
  A.health = function (f) {
    const parts = [];
    const add = (key, label, max, got, fix) => parts.push({ key, label, max, got: Math.max(0, Math.min(max, got)), fix });
    // diversification: top 10 holdings ≤ 50% is healthy, 90%+ is not
    add("conc", "Diversification", 20, f.top10 == null ? 20 : 20 * (1 - Math.max(0, f.top10 - 0.5) / 0.4),
      f.top10 > 0.6 ? `Your 10 biggest holdings are ${(f.top10 * 100).toFixed(0)}% of the portfolio.` : null);
    add("limits", "Position limits", 15, 15 - 5 * f.limitBreaches,
      f.limitBreaches ? `${f.limitBreaches} holding/sector/fund-house above your limit.` : null);
    add("dups", "No duplicate funds", 15, 15 - 5 * f.dupGroups,
      f.dupGroups ? `${f.dupFunds} funds in ${f.dupGroups} group(s) move almost identically. Consider keeping the best of each.` : null);
    add("perf", "Beating the index", 25, f.xirrGap == null ? 12.5 : 12.5 + (f.xirrGap / 0.04) * 12.5,
      f.xirrGap != null && f.xirrGap < 0 ? `Your XIRR is ${(Math.abs(f.xirrGap) * 100).toFixed(1)} points below the same money in the index.` : null);
    add("lag", "Few laggards", 15, f.holdings ? 15 * (1 - f.laggards / Math.max(1, f.holdings) / 0.4) : 15,
      f.laggards ? `${f.laggards} holding(s) are below your LAGGING thresholds (3-year return, or 1-year if younger).` : null);
    add("mix", "On target mix", 10, !f.hasTargets ? 5 : 10 - (f.maxDrift / 0.1) * 10,
      !f.hasTargets ? "Set a target mix to track drift." : f.maxDrift > 0.05 ? `Your mix is ${(f.maxDrift * 100).toFixed(0)} points off target.` : null);
    const score = Math.round(parts.reduce((s, p) => s + p.got, 0));
    const fixes = parts.filter((p) => p.fix).sort((a, b) => (b.max - b.got) - (a.max - a.got)).map((p) => p.fix);
    return { score, parts, fixes };
  };

  g.Analytics = A;
})(globalThis);
