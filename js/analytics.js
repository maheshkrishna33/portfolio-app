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

  // ------------------------------------------------------------ ranking (shared)
  /** Rank rows on several measures: worst gets 1 point, best gets n (ties share), score = Σ weight × points. */
  A.rankBy = function (rows, metrics, weights, missing) {
    rows.forEach((r) => { r.pts = {}; r.rank = {}; r.of = {}; });
    for (const [k] of metrics) {
      const have = rows.filter((r) => r[k] != null).sort((a, b) => a[k] - b[k]), m = have.length;
      for (let i = 0; i < m;) {
        let j = i;
        while (j + 1 < m && have[j + 1][k] === have[i][k]) j++;
        for (let x = i; x <= j; x++) { have[x].pts[k] = (i + j + 2) / 2; have[x].rank[k] = m - j; have[x].of[k] = m; }
        i = j + 1;
      }
      rows.filter((r) => r[k] == null).forEach((r) => { r.pts[k] = missing === "zero" ? 0 : (m + 1) / 2; });
    }
    const max = metrics.reduce((a, [k]) => a + (weights[k] || 0) * rows.length, 0) || 1;
    rows.forEach((r) => { r.score = metrics.reduce((a, [k]) => a + (weights[k] || 0) * r.pts[k], 0); r.sp = r.score / max; });
    rows.sort((a, b) => b.score - a.score || (b.r5y ?? -9) - (a.r5y ?? -9));
    rows.forEach((r, i) => (r.pos = i + 1));
    return rows;
  };

  // ------------------------------------------------------------ suggestions
  // Quality + Growth + Price + People, the way fund houses describe picking stocks (e.g. Motilal
  // Oswal's QGLP, PEG / "growth at a reasonable price"). The daily job keeps only companies that
  // clear the quality + growth bar (tools/suggest_core.py); here the live price and the latest
  // shareholding filings are added, each company gets a 0-100 score, and its reasons and risks.
  A.SUGGEST = { peMax: 70, pegMax: 1.5, pledgeMax: 25, strong: 75, good: 62, gCap: 0.35 };
  const lin = (v, a, b, pts) => (v == null ? 0 : Math.max(0, Math.min(1, (v - a) / (b - a))) * pts);
  const P = (v, dp = 0) => `${(v * 100).toFixed(dp)}%`;
  const cr = (v) => `₹${Math.round(v).toLocaleString("en-IN")} Cr`;
  const fyOf = (iso) => `FY${String(+iso.slice(0, 4) % 100).padStart(2, "0")}`;
  const monOf = (iso) => new Date(iso + "T00:00:00Z").toLocaleString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

  /** data: suggestions.json; prices {SYM: price}; shp {SYM: {fii, dii, prom, pledge, *_prev, q}} (any may be missing);
   *  held: Set of SYM you own. -> {picks, pricey, blocked, low, considered} */
  A.suggest = function (data, prices = {}, shp = {}, held = new Set()) {
    const S = A.SUGGEST, out = { picks: [], pricey: [], blocked: [], low: [], considered: (data?.stocks || []).length };
    for (const c of data?.stocks || []) {
      const price = prices[c.sym] ?? c.price;
      if (!price || !c.eps) continue;
      const pe = price / c.eps, g = Math.min(c.ni_cagr, S.gCap), peg = pe / (g * 100);
      const indPe = data.ind_pe?.[c.ind] ?? null, rel = indPe ? pe / indPe : null;
      const h = shp[c.sym] || null;
      const d = (a, b) => (a != null && b != null ? +(a - b).toFixed(2) : null);
      const dF = h ? d(h.fii, h.fii_prev) : null, dD = h ? d(h.dii, h.dii_prev) : null, dP = h ? d(h.prom, h.prom_prev) : null;
      const row = { ...c, price, pe, peg, indPe, rel, h, dF, dD, dP, held: held.has(c.sym) };
      if (!(pe > 0 && pe <= S.peMax && peg <= S.pegMax)) { out.pricey.push(row); continue; }
      if (h && h.pledge > S.pledgeMax) { out.blocked.push(row); continue; }
      const q = c.q, qv = q ? (q.yoy ?? q.run ?? null) : null;  // latest quarter: vs a year ago, else vs last year's average quarter
      row.qv = qv;
      const growth = lin(Math.min(c.ni_cagr, 0.5), 0.15, 0.4, 18) + lin(Math.min(c.rev_cagr, 0.4), 0.1, 0.3, 10)
        + (qv == null ? 2 : qv >= 0.15 ? 7 : qv >= 0 ? 4 : 0)
        - (c.ni_cagr > 0.6 ? 5 : 0) - (c.ni_cagr > c.rev_cagr + 0.15 ? 4 : 0);  // low-base / margin-only growth is less dependable
      const quality = lin(c.roe, 0.15, 0.35, 13) + (c.down_years === 0 ? 4 : 0)
        + (c.fin ? lin(c.roe_avg, 0.12, 0.25, 7) + 3 : lin(c.cash, 0.6, 1.1, 7) + lin(1 - c.de, 0, 1, 6));
      const value = lin(S.pegMax - peg, 0, 1, 15) + (rel == null ? 5 : lin(1.3 - rel, 0, 0.6, 10));
      const people = !h ? 4 : Math.max(0, lin((dF ?? 0) + (dD ?? 0), -2, 2, 7) + (dP == null ? 1.5 : dP >= 0 ? 3 : dP > -1 ? 1.5 : 0) - (h.pledge > 0 ? 3 : 0));
      row.parts = { growth: Math.max(0, growth), quality, value, people };
      row.score = Math.round(Math.max(0, growth) + quality + value + people);
      row.tier = row.score >= S.strong ? "strong" : row.score >= S.good ? "good" : null;
      // the profile of past multibaggers: a smaller company still growing fast and steadily, earning well, not
      // yet expensive, with the latest quarter still growing and promoters not selling or pledging
      row.multi = row.score >= 70 && ["mid", "small", "micro"].includes(c.cap) && c.ni_cagr >= 0.25 && c.ni_cagr <= 0.8 && c.rev_cagr >= 0.18
        && c.down_years === 0 && qv != null && qv >= 0.1 && peg <= 1 && c.roe >= 0.18
        && !(dP != null && dP < -0.5) && !(h && h.pledge > 5);
      // ---- reasons
      const why = [];
      why.push(`Profit grew ${P(c.ni_cagr)} a year for 3 years (${cr(c.ni[0])} in ${fyOf(A.addDays(c.fy, -1095))} → ${cr(c.ni[3])} in ${fyOf(c.fy)}).`);
      why.push(`Sales grew ${P(c.rev_cagr)} a year over the same 3 years.`);
      if (q && q.yoy != null && q.yoy > 0) why.push(`Latest quarter (${monOf(q.date)}): profit up ${P(q.yoy)} on a year earlier${q.rev_yoy != null ? `, sales up ${P(q.rev_yoy)}` : ""}.`);
      else if (q && q.yoy == null && q.run != null && q.run > 0) why.push(`Latest quarter (${monOf(q.date)}): profit of ${cr(q.ni)} is ${P(q.run)} above last year's average quarter.`);
      if (c.down_years === 0) why.push("Profit rose in every one of the last 3 years.");
      why.push(`Return on equity ${P(c.roe)}: it earns about ₹${Math.round(c.roe * 100)} a year on every ₹100 of shareholders' money.`);
      if (!c.fin && c.de != null && c.de < 0.3) why.push(c.de < 0.05 ? "Practically no debt." : `Low debt: borrowings are ${P(c.de)} of equity.`);
      if (!c.fin && c.cash >= 0.9) why.push(`Profits are real cash: operating cash flow was ${P(c.cash)} of profit over 3 years.`);
      if (peg <= 1) why.push(`Reasonably priced for its growth: P/E ${pe.toFixed(1)} against profit growth of ${P(c.ni_cagr)} (PEG ${peg.toFixed(2)}; under 1 is cheap for the growth).`);
      if (rel != null && rel < 0.9) why.push(`Cheaper than its industry: P/E ${pe.toFixed(1)} vs ${indPe.toFixed(1)} for ${c.ind} companies.`);
      if (dD != null && dD >= 0.3) why.push(`Domestic institutions (mutual funds, insurers) raised their stake by ${dD.toFixed(2)} pts to ${h.dii.toFixed(2)}% (${h.q}).`);
      if (dF != null && dF >= 0.3) why.push(`Foreign institutions raised their stake by ${dF.toFixed(2)} pts to ${h.fii.toFixed(2)}% (${h.q}).`);
      if (dP != null && dP > 0.1) why.push(`Promoters raised their own stake by ${dP.toFixed(2)} pts to ${h.prom.toFixed(2)}%.`);
      // ---- risks
      const risk = [];
      if (c.cap === "micro") risk.push("Microcap: a small, thinly traded company. Prices can swing 40-60% and it can be hard to sell in a falling market.");
      else if (c.cap === "small") risk.push("Small cap: can fall 30-50% in a bad market even if the business is fine.");
      if (c.ni_cagr > 0.6) risk.push(`Very fast growth from a low base (${cr(c.ni[0])} profit 3 years ago). Growth this fast rarely continues.`);
      if (c.ni_cagr > c.rev_cagr + 0.15) risk.push("Profit grew much faster than sales (margins widened). That part of the growth may not repeat.");
      if (!q) risk.push("The latest quarterly result isn't in the data. Check the last quarter before buying.");
      else if (q.yoy != null && q.yoy < 0) risk.push(`Latest quarter's profit fell ${P(-q.yoy)} on a year earlier.`);
      else if (q.yoy == null && q.run != null && q.run < 0) risk.push(`Latest quarter's profit (${cr(q.ni)}) is ${P(-q.run)} below last year's average quarter.`);
      if (c.down_years > 0) risk.push(`Profit fell in ${c.down_years} of the last 3 years: growth isn't steady.`);
      if (!c.fin && c.de >= 0.5) risk.push(`Debt is ${P(c.de)} of equity.`);
      if (!c.fin && c.debt && c.debt[3] > 1.5 * c.debt[0] && c.debt[3] > 100) risk.push(`Debt rose from ${cr(c.debt[0])} to ${cr(c.debt[3])} in 3 years.`);
      if (!c.fin && c.cash < 0.8) risk.push(`Only ${P(c.cash)} of profit came in as cash over 3 years.`);
      if (c.fin) risk.push("Lender / financial company: bad-loan levels and capital aren't covered by this screen. Check them.");
      if (rel != null && rel > 1.2) risk.push(`Valued above its industry: P/E ${pe.toFixed(1)} vs ${indPe.toFixed(1)}.`);
      if (pe > 45) risk.push(`High P/E (${pe.toFixed(1)}): little room for disappointment.`);
      if (c.r1y != null && c.r1y > 1) risk.push(`Price is already up ${P(c.r1y)} in a year: some of the growth may be priced in.`);
      if (dF != null && dF <= -0.5) risk.push(`Foreign institutions cut their stake by ${(-dF).toFixed(2)} pts (${h.q}).`);
      if (dD != null && dD <= -0.5) risk.push(`Domestic institutions cut their stake by ${(-dD).toFixed(2)} pts (${h.q}).`);
      if (dP != null && dP <= -0.5) risk.push(`Promoters sold: their stake fell ${(-dP).toFixed(2)} pts to ${h.prom.toFixed(2)}%.`);
      if (h && h.pledge > 0) risk.push(`Promoters have pledged ${h.pledge.toFixed(1)}% of their shares (forced selling if the price falls).`);
      row.why = why; row.risk = risk;
      (row.tier ? out.picks : out.low).push(row);
    }
    out.picks.sort((a, b) => b.score - a.score);
    out.pricey.sort((a, b) => b.ni_cagr - a.ni_cagr);
    return out;
  };

  /** Funds worth a look: in each category, the best-ranked Direct plans (your "Rate my funds" weights)
   *  that also beat the category's index over 5 and 3 years. fr = fundrank.json. */
  A.FUND_METRICS = [["r5y", "5Y p.a."], ["r1y", "1Y"], ["r6m", "6M"], ["r3y", "3Y p.a."], ["excess", "vs index (3Y)"]];
  A.fundPicks = function (fr, weights, missing, heldCodes = new Set(), per = 3) {
    const F = fr.fields, ix = Object.fromEntries(F.map((f, i) => [f, i]));
    return Object.keys(fr.cats).map((cat) => {
      const b = fr.bench[cat] || {};
      const all = fr.funds.filter((f) => f[ix.cat] === cat).map((f) => ({ code: f[ix.code], name: f[ix.name], plan: f[ix.plan], amc: fr.amcs[f[ix.amc]] || "",
        r6m: f[ix.r6m], r1y: f[ix.r1y], r3y: f[ix.r3y], r5y: f[ix.r5y] }));
      const heldHere = all.filter((r) => heldCodes.has(r.code));
      const rows = all.filter((r) => r.plan === "D" && r.r5y != null);
      rows.forEach((r) => { r.excess = r.r3y != null && b.r3y != null ? r.r3y - b.r3y : null; });
      A.rankBy(rows, A.FUND_METRICS, weights, missing);
      const ok = rows.filter((r) => b.r5y != null && b.r3y != null && r.r5y - b.r5y >= 0.015 && r.r3y - b.r3y >= 0.01);
      const picks = ok.slice(0, per).map((r) => ({ ...r, n: rows.length, held: heldCodes.has(r.code),
        why: [`#${r.pos} of ${rows.length} ${fr.cats[cat]} funds (Direct plans, 5+ years old) on your “Rate my funds” weights.`,
          `5 years: ${P(r.r5y, 1)} a year vs ${P(b.r5y, 1)} for the ${b.name}, ${((r.r5y - b.r5y) * 100).toFixed(1)} pts a year better.`,
          `3 years: ${P(r.r3y, 1)} a year vs ${P(b.r3y, 1)}.`, `1 year: ${P(r.r1y, 1)}.`] }));
      return { cat, label: fr.cats[cat], bench: b, picks, n: rows.length, heldCount: heldHere.length,
        heldNames: heldHere.map((r) => r.name) };
    });
  };

  // ------------------------------------------------------------ activity (latest transactions)
  /** Every transaction of every holding (incl. sold ones), newest first, labelled by what it did:
   *  new = first buy · add = bought more · re = bought again after selling everything · bonus = free units (price 0)
   *  part = sold some · exit = sold everything. Units before/after, average cost after (FIFO, like the
   *  holdings screen) and the gain booked on each sale are included. */
  A.ACT_LABEL = { new: "New holding", add: "Added units", re: "Bought again", bonus: "Bonus / free units", part: "Sold some units", exit: "Sold all units" };
  A.activity = function (holdings) {
    const out = [], E = 1e-9;
    for (const h of holdings) {
      const ts = [...(h.transactions || [])].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
      const lots = [];
      let units = 0, ever = false;
      for (const t of ts) {
        const before = units;
        let act, gain = null;
        if (t.type === "BUY") {
          act = !(t.price > 0) ? "bonus" : before > E ? "add" : ever ? "re" : "new";
          lots.push({ u: t.units, p: t.price }); units += t.units; ever = true;
        } else {
          let rem = t.units; gain = 0;
          while (rem > E && lots.length) {
            const l = lots[0], k = Math.min(l.u, rem);
            gain += k * (t.price - l.p); l.u -= k; rem -= k;
            if (l.u <= E) lots.shift();
          }
          units = Math.max(0, before - t.units);
          act = units <= 1e-6 ? "exit" : "part";
        }
        const inv = lots.reduce((s, l) => s + l.u * l.p, 0);
        out.push({ id: t.id, hid: h.id, name: h.name, kind: h.kind, account: t.account, date: t.date, type: t.type, act,
          units: t.units, price: t.price, amount: t.units * t.price, before, after: units, avgAfter: units > 1e-6 ? inv / units : null, gain, note: t.note || "" });
      }
    }
    return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id));
  };

  g.Analytics = A;
})(globalThis);
