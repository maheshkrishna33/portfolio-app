// Screens shared by the phone app and the PC app (the PC copies this file to static/):
// Performance, Health, Goals. Each app passes an "adapter" that knows where its data lives:
//   ad.portfolio()         -> {holdings} (with sold holdings, each with .transactions)
//   ad.series(codes, syms) -> {mf: {code: series}, stock: {sym: series}, stockFreq: "W" | "M"}
//   ad.exposure()          -> exposure result (caps, holdings rows with sector / amc)
//   ad.ratings()           -> {funds: [{id, code, benchmark}]}   (fund → benchmark key)
//   ad.perf()              -> {id: {r1y, r3y}}
//   ad.getSettings()       -> {targets, limits, goals}
//   ad.setSetting(key, v)
//   ad.today, ad.thresholds -> {y1, y3} (percent), ad.toast(msg)
(function (g) {
  "use strict";
  const A = () => g.Analytics;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf0 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
  const inr = (v) => (v == null || !isFinite(v) ? "—" : (v < 0 ? "−₹" : "₹") + nf0.format(Math.abs(v)));
  const signed = (v) => (v == null ? "—" : (v > 0 ? "+" : "") + inr(v));
  const short = (v) => { if (v == null) return "—"; const a = Math.abs(v), s = v < 0 ? "−" : ""; return a >= 1e7 ? `${s}₹${(a / 1e7).toFixed(2)} Cr` : a >= 1e5 ? `${s}₹${(a / 1e5).toFixed(2)} L` : inr(v); };
  const pct = (v, sign = true, dp = 1) => (v == null || !isFinite(v) ? "—" : (sign && v > 0 ? "+" : "") + (v * 100).toFixed(dp) + "%");
  const cls = (v) => (v == null ? "" : v > 0 ? "up" : v < 0 ? "down" : "");
  const nm = (n) => esc(String(n || "").split(" - ")[0]);
  const ls = { get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } } };
  const card = (title, body, sub = "") => `<div class="an-card"><div class="an-h"><h3>${title}</h3>${sub}</div>${body}</div>`;
  const bar = (frac, color = "var(--accent)") => `<span class="an-bar"><span style="width:${Math.max(0, Math.min(1, frac)) * 100}%;background:${color}"></span></span>`;
  const V = {};

  // ---------------------------------------------------------------- shared data loading
  async function load(ad, { needSeries = true } = {}) {
    const p = await ad.portfolio();
    const hs = p.holdings;
    const idxCodes = Object.values(A().INDEX).flatMap((x) => x[1]);
    const funds = hs.filter((h) => h.kind === "mf" && h.symbol), stocks = hs.filter((h) => h.kind === "stock" && h.symbol);
    const series = needSeries ? await ad.series([...new Set([...funds.map((h) => h.symbol), ...idxCodes])], [...new Set(stocks.map((h) => h.symbol))])
      : { mf: {}, stock: {}, stockFreq: "W" };
    const n50 = series.mf[A().INDEX.nifty50[1][0]];
    const idx = (key, stitch = true) => {  // index series; years before its index fund existed use Nifty 50 movements
      const s = A().mix(A().INDEX[key][1].map((c) => series.mf[c]));
      return key === "nifty50" || !stitch ? s : A().splice(s, n50);
    };
    idx.start = (key) => (series.mf[A().INDEX[key][1][0]] || [[null]])[0][0];
    const sOf = (h) => (h.kind === "mf" ? series.mf[h.symbol] : series.stock[h.symbol]) || null;
    return { hs, live: hs.filter((h) => h.units > 1e-9 && h.value > 0), series, idx, sOf };
  }

  // ---------------------------------------------------------------- Performance
  V.performance = async function (el, ad) {
    el.innerHTML = `<div class="an-card muted">Loading price history for your holdings and the indices… (first time about a minute)</div>`;
    const D = await load(ad);
    const R = (await ad.ratings().catch(() => ({ funds: [] }))) || { funds: [] };
    const benchOf = new Map((R.funds || []).map((f) => [f.code, f.benchmark]));
    const st = { idx: ls.get("an.idx", "nifty500"), period: ls.get("an.period", "all") };
    const today = ad.today;
    const draw = () => {
      const ix = D.idx(st.idx);
      // 1) you vs index
      const scopes = [["All holdings", D.hs], ["Mutual funds", D.hs.filter((h) => h.kind === "mf")], ["Stocks", D.hs.filter((h) => h.kind === "stock")]];
      const vs = scopes.map(([l, list]) => [l, A().vsIndex(list, ix, today)]).filter(([, v]) => v);
      const vsHtml = `<div class="an-ctl"><label>Compare with <select id="anIdx">${Object.entries(A().INDEX).filter(([k]) => !["it", "infra", "microcap250"].includes(k))
          .map(([k, [n]]) => `<option value="${k}" ${k === st.idx ? "selected" : ""}>${n}</option>`).join("")}</select></label></div>
        <div class="an-table"><div class="an-tr an-th"><span>Holdings</span><span>Your value</span><span>Same money in ${esc(A().INDEX[st.idx][0])}</span><span>Your XIRR</span><span>Index XIRR</span></div>
        ${vs.map(([l, v]) => `<div class="an-tr"><span><b>${l}</b><small>${inr(v.invested)} invested since ${esc(v.first)}</small></span>
          <span>${short(v.value)}</span><span>${short(v.idxValue)}<small class="${cls(v.value - v.idxValue)}">${v.value >= v.idxValue ? "you're ahead by " : "index ahead by "}${short(Math.abs(v.value - v.idxValue))}</small></span>
          <span class="${cls(v.xirr)}"><b>${pct(v.xirr)}</b></span><span>${pct(v.idxXirr)}<small class="${cls((v.xirr ?? 0) - (v.idxXirr ?? 0))}">${pct((v.xirr ?? 0) - (v.idxXirr ?? 0))} pts</small></span></div>`).join("")}</div>
        <p class="an-note">Every rupee you invested or took out is replayed on the same dates into a ${esc(A().INDEX[st.idx][0])} index fund (Direct, so dividends are included).
          ${st.idx !== "nifty50" && D.idx.start(st.idx) && vs[0] && vs[0][1].first < D.idx.start(st.idx) ? `Before ${esc(D.idx.start(st.idx))} (when its index fund started) the Nifty 50's movements stand in for it.` : ""}
          ${vs[0] && vs[0][1].early ? `${vs[0][1].early} transaction(s) are older than any index data and use its first NAV.` : ""}</p>`;
      // 2) gain contribution
      const y = today.slice(0, 4), fyStart = today.slice(5) >= "04-01" ? `${y}-04-01` : `${+y - 1}-04-01`;
      const start = st.period === "ytd" ? `${y}-01-01` : st.period === "fy" ? fyStart : null;
      const c = A().contribution(D.hs, start, (h) => { const s = D.sOf(h); return s ? A().on(s, A().addDays(start, -1)) : null; });
      const maxAbs = Math.max(1, ...c.rows.map((r) => Math.abs(r.gain)));
      const row = (r) => `<div class="an-row"><span class="an-name">${nm(r.name)}<small>${r.kind === "mf" ? "Fund" : "Stock"}${r.share != null ? ` · ${pct(r.share, false)} of the total` : ""}</small></span>
        ${bar(Math.abs(r.gain) / maxAbs, r.gain >= 0 ? "var(--up)" : "var(--down)")}<b class="${cls(r.gain)}">${signed(r.gain)}</b></div>`;
      const losers = c.rows.filter((r) => r.gain < 0).slice(-5).reverse();
      const conHtml = `<div class="an-ctl an-chips" id="anPer">${[["all", "Since you started"], ["fy", "This financial year"], ["ytd", "This calendar year"]]
          .map(([k, l]) => `<button class="${st.period === k ? "on" : ""}" data-p="${k}">${l}</button>`).join("")}</div>
        <p>Total gain ${start ? `since ${esc(start)}` : "so far"} (booked + on paper): <b class="${cls(c.total)}">${signed(c.total)}</b>.
          ${c.top5Share != null ? `Your top 5 holdings made <b>${pct(c.top5Share, false, 0)}</b> of the gains.` : ""}</p>
        <h4>Biggest contributors</h4>${c.rows.filter((r) => r.gain > 0).slice(0, 10).map(row).join("") || `<p class="muted">None.</p>`}
        ${losers.length ? `<h4>Biggest drags</h4>${losers.map(row).join("")}` : ""}`;
      // 3) risk (3 years)
      const bench50 = D.idx("nifty50"), freqOf = (h) => (h.kind === "stock" ? D.series.stockFreq : "W");
      const rk = D.live.map((h) => ({ h, r: A().risk(D.sOf(h), bench50, today, 3, freqOf(h)) })).filter((x) => x.r);
      const total = D.live.reduce((s, h) => s + h.value, 0);
      const blend = A().blend(D.live.filter((h) => D.sOf(h)).map((h) => ({ w: h.value / total, s: D.sOf(h) })), today, 3, D.series.stockFreq === "M" ? "M" : "W");
      const pr = A().risk(blend, bench50, today, 3, D.series.stockFreq === "M" ? "M" : "W");
      const nRisk = A().risk(bench50, bench50, today, 3, "W");
      rk.sort((a, b) => (b.r.sharpe ?? -9) - (a.r.sharpe ?? -9));
      const rr = (label, r, sub = "") => `<div class="an-tr"><span><b>${label}</b>${sub}</span><span>${pct(r.cagr)}</span><span>${pct(r.vol, false)}</span>
        <span class="down">${pct(r.maxDD)}</span><span class="${cls((r.sharpe ?? 0) - 0.5)}">${r.sharpe == null ? "—" : r.sharpe.toFixed(2)}</span><span>${r.beta == null ? "—" : r.beta.toFixed(2)}</span></div>`;
      const riskHtml = `<div class="an-table an-6"><div class="an-tr an-th"><span>Last 3 years</span><span>Return p.a.</span><span>Volatility</span><span>Worst fall</span><span>Sharpe</span><span>Beta</span></div>
        ${pr ? rr("Your portfolio", pr, "<small>today's mix, held for 3 years</small>") : ""}${nRisk ? rr("Nifty 50", nRisk) : ""}
        ${rk.map((x) => rr(nm(x.h.name), x.r, `<small>${x.h.kind === "mf" ? "Fund" : "Stock"}</small>`)).join("")}</div>
        <p class="an-note">Volatility = how much it swings in a year. Worst fall = biggest drop from a peak. Sharpe = return above ${pct(A().RISK_FREE, false)} (FD-like) per unit of volatility; above 1 is good, below 0.5 weak. Beta = how strongly it moves with the Nifty 50 (1.3 = 30% bigger swings).
          ${D.series.stockFreq === "M" ? " Stocks use month-end prices here (the Android/PC apps use weekly)." : ""} Sorted by Sharpe, best first.</p>`;
      // 4) rolling consistency (funds)
      const fr = D.live.filter((h) => h.kind === "mf").map((h) => {
        const bk = benchOf.get(h.symbol) || "nifty500";
        return { h, bk, r: A().rolling(D.sOf(h), D.idx(A().INDEX[bk] ? bk : "nifty500", false), 3, "W") };
      }).filter((x) => x.r).sort((a, b) => b.r.beat - a.r.beat || b.r.avgExcess - a.r.avgExcess);
      const rolHtml = `<div class="an-table an-6"><div class="an-tr an-th"><span>Fund (benchmark)</span><span>Beat index in</span><span>Avg 3Y</span><span>Worst 3Y</span><span>Best 3Y</span><span>Avg vs index</span></div>
        ${fr.map((x) => `<div class="an-tr"><span><b>${nm(x.h.name)}</b><small>${esc(A().INDEX[x.bk]?.[0] || "")} · ${x.r.n} periods since ${esc(x.r.since.slice(0, 4))}</small></span>
          <span><b class="${x.r.beat >= 0.6 ? "up" : x.r.beat < 0.4 ? "down" : ""}">${pct(x.r.beat, false, 0)}</b>${bar(x.r.beat, x.r.beat >= 0.6 ? "var(--up)" : x.r.beat < 0.4 ? "var(--down)" : "var(--accent)")}</span>
          <span>${pct(x.r.avg)}</span><span class="${cls(x.r.min)}">${pct(x.r.min)}</span><span>${pct(x.r.max)}</span><span class="${cls(x.r.avgExcess)}">${pct(x.r.avgExcess)}</span></div>`).join("") || `<p class="muted">Not enough history.</p>`}</div>
        <p class="an-note">Every 3-year period in the fund's history, one week apart: in what share did it beat its index? A fund that beats it 70%+ of the time is consistent; one great 3-year number can hide years of lagging.</p>`;
      el.innerHTML = card("You vs the index", vsHtml) + card("Where your gains came from", conHtml) + card("Risk", riskHtml) + card("Consistency (rolling 3-year returns)", rolHtml);
      el.querySelector("#anIdx").addEventListener("change", (e) => { st.idx = e.target.value; ls.set("an.idx", st.idx); draw(); });
      el.querySelector("#anPer").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { st.period = b.dataset.p; ls.set("an.period", st.period); draw(); } });
    };
    draw();
  };

  // ---------------------------------------------------------------- Health
  const DEFAULT_LIMITS = { stock: 5, fund: 15, sector: 25, amc: 30 };
  const CAPS = ["Large cap", "Mid cap", "Small cap", "Micro cap", "Flexible", "Other listed"];
  V.health = async function (el, ad) {
    el.innerHTML = `<div class="an-card muted">Checking your portfolio…</div>`;
    const [D, ex, perf, S] = await Promise.all([load(ad), ad.exposure(), ad.perf().catch(() => ({})), ad.getSettings()]);
    const st = { money: ls.get("an.money", 50000), view: ls.get("an.mixView", "asset"), thr: ls.get("an.dupThr", 0.95) };
    let limits = { ...DEFAULT_LIMITS, ...(S.limits || {}) }, targets = S.targets || null;
    const today = ad.today, total = D.live.reduce((s, h) => s + h.value, 0);
    const rowsById = new Map((ex.holdings || []).map((r) => [r.id, r]));
    const draw = () => {
      // duplicates (funds)
      const fundItems = D.live.filter((h) => h.kind === "mf" && D.sOf(h)).map((h) => ({ id: h.id, name: h.name, s: D.sOf(h), value: h.value }));
      const dup = A().duplicates(fundItems, today, st.thr, 3);
      const byId = new Map(D.live.map((h) => [h.id, h]));
      const r3 = (id) => perf[id]?.r3y ?? perf[String(id)]?.r3y;
      const dupHtml = dup.groups.length ? dup.groups.map((g2) => {
        const fs = g2.map((id) => byId.get(id)).sort((a, b) => (r3(b.id) ?? -9) - (r3(a.id) ?? -9));
        const corr = dup.pairs.filter((p) => g2.includes(p.a));
        return `<div class="an-group"><p>These ${fs.length} funds moved almost identically (weekly correlation ${(Math.min(...corr.map((p) => p.corr)) * 100).toFixed(0)}–${(Math.max(...corr.map((p) => p.corr)) * 100).toFixed(0)}% over 3 years):</p>
          ${fs.map((h, i) => `<div class="an-row"><span class="an-name">${i === 0 ? "★ " : ""}${nm(h.name)}<small>${short(h.value)} · 3Y ${pct(r3(h.id))} p.a.${i === 0 ? " · best 3Y of the group" : ""}</small></span></div>`).join("")}
          <p class="an-note">Owning several of these adds paperwork but little diversification. Consider putting new money only into the strongest one.</p></div>`;
      }).join("") : `<p>No two of your funds move almost identically. 👍</p>`;
      // target mix
      const assetBuckets = [{ key: "Mutual funds", value: D.live.filter((h) => h.kind === "mf").reduce((s, h) => s + h.value, 0) },
        { key: "Stocks", value: D.live.filter((h) => h.kind === "stock").reduce((s, h) => s + h.value, 0) }];
      const capBuckets = CAPS.map((c) => ({ key: c, value: (ex.caps || []).find((x) => x.name === c)?.value || 0 })).filter((b) => b.value > 0 || (targets?.cap?.[b.key]));
      const tg = targets || {};
      const buckets = (st.view === "asset" ? assetBuckets : capBuckets).map((b) => ({ ...b, target: (st.view === "asset" ? tg.asset : tg.cap)?.[b.key] ?? null }));
      const hasT = buckets.some((b) => b.target);
      const rb = hasT ? A().rebalance(buckets.map((b) => ({ ...b, target: b.target || 0 })), +st.money || 0) : null;
      const mixHtml = `<div class="an-ctl an-chips" id="anMix"><button class="${st.view === "asset" ? "on" : ""}" data-v="asset">Funds vs stocks</button><button class="${st.view === "cap" ? "on" : ""}" data-v="cap">Large / mid / small</button></div>
        <div class="an-table an-5"><div class="an-tr an-th"><span>Bucket</span><span>Now</span><span>Target %</span><span>Drift</span><span>Put in next</span></div>
        ${buckets.map((b, i) => { const r = rb?.rows[i]; return `<div class="an-tr"><span><b>${esc(b.key)}</b><small>${short(b.value)}</small></span><span>${pct(b.value / (buckets.reduce((s, x) => s + x.value, 0) || 1), false)}</span>
          <span><input type="number" min="0" max="100" step="1" data-t="${esc(b.key)}" value="${b.target ?? ""}" placeholder="%"></span>
          <span class="${r ? (Math.abs(r.drift) > 0.05 ? "down" : "") : ""}">${r ? pct(r.drift) : "—"}</span><span>${r ? `<b>${inr(r.add)}</b>` : "—"}</span></div>`; }).join("")}</div>
        <div class="an-ctl"><label>Amount you'll invest next <input type="number" id="anMoney" min="0" step="1000" value="${st.money}"></label></div>
        <p class="an-note">${hasT ? `Targets add up to ${buckets.reduce((s, b) => s + (+b.target || 0), 0)}% (scaled to 100). “Put in next” splits your next investment so the mix moves toward the targets — no selling needed.` : "Type your target % for each bucket to see the drift and where your next investment should go."}
          ${st.view === "cap" ? " Funds count by their SEBI category (flexi/ELSS/thematic = Flexible); stocks by Nifty index membership." : ""}</p>`;
      // limits
      const br = A().limits(D.live, { stock: limits.stock / 100, fund: limits.fund / 100, sector: limits.sector / 100, amc: limits.amc / 100 },
        (h) => rowsById.get(h.id)?.sector, (h) => rowsById.get(h.id)?.amc);
      const limHtml = `<div class="an-ctl an-limits">${[["stock", "Any one stock"], ["fund", "Any one fund"], ["sector", "Any one sector (stocks)"], ["amc", "Any one fund house"]]
          .map(([k, l]) => `<label>${l} ≤ <input type="number" min="0" max="100" step="0.5" data-l="${k}" value="${limits[k]}">%</label>`).join("")}</div>
        ${br.length ? br.map((b) => `<div class="an-row"><span class="an-name">${esc(b.type)}: ${nm(b.name)}<small>limit ${pct(b.limit, false, 0)} · over by ${short(b.excess)}</small></span>${bar(b.pct / (b.limit * 2), "var(--down)")}<b class="down">${pct(b.pct, false)}</b></div>`).join("")
          : `<p>Everything is within your limits. 👍</p>`}
        <p class="an-note">Percent of your whole portfolio. To fix a breach without selling, stop adding to it and grow the rest. Set a limit to 0 to switch it off.</p>`;
      // health score
      const lag = D.live.filter((h) => { const p = perf[h.id] || perf[String(h.id)]; const v = p?.r3y ?? p?.r1y; return v != null && v * 100 < (p?.r3y != null ? ad.thresholds.y3 : ad.thresholds.y1); }).length;
      const vAll = A().vsIndex(D.hs, D.idx(ls.get("an.idx", "nifty500")), today);
      const sorted = [...D.live].sort((a, b) => b.value - a.value);
      const hs = A().health({ top10: total ? sorted.slice(0, 10).reduce((s, h) => s + h.value, 0) / total : null, limitBreaches: br.length,
        dupGroups: dup.groups.length, dupFunds: dup.groups.reduce((s, g2) => s + g2.length, 0), xirrGap: vAll && vAll.xirr != null && vAll.idxXirr != null ? vAll.xirr - vAll.idxXirr : null,
        laggards: lag, holdings: D.live.length, maxDrift: rb ? rb.maxDrift : 0, hasTargets: !!hasT });
      const color = hs.score >= 75 ? "var(--up)" : hs.score >= 50 ? "var(--accent)" : "var(--down)";
      const scoreHtml = `<div class="an-score"><div class="an-big" style="color:${color}">${hs.score}<small>/100</small></div>
          <div class="an-parts">${hs.parts.map((p) => `<div class="an-row"><span class="an-name">${p.label}</span>${bar(p.got / p.max, p.got / p.max >= 0.75 ? "var(--up)" : p.got / p.max >= 0.4 ? "var(--accent)" : "var(--down)")}<b>${Math.round(p.got)}/${p.max}</b></div>`).join("")}</div></div>
        ${hs.fixes.length ? `<h4>What would help most</h4><ol class="an-fixes">${hs.fixes.slice(0, 3).map((f) => `<li>${esc(f)}</li>`).join("")}</ol>` : "<p>Nothing major to fix. 👍</p>"}
        <p class="an-note">Laggards use your “LAGGING” thresholds (1Y &lt; ${ad.thresholds.y1}%, 3Y &lt; ${ad.thresholds.y3}%). “Beating the index” compares your XIRR with the same money in the ${esc(A().INDEX[ls.get("an.idx", "nifty500")][0])} (change it on the Performance screen).</p>`;
      el.innerHTML = card("Portfolio health", scoreHtml) + card("Duplicate funds", dupHtml +
          `<div class="an-ctl"><label>Flag funds that move together more than <select id="anThr">${[0.9, 0.93, 0.95, 0.97].map((v) => `<option value="${v}" ${v === st.thr ? "selected" : ""}>${v * 100}%</option>`).join("")}</select> of the time</label></div>`)
        + card("Target mix &amp; rebalancing", mixHtml) + card("Position limits", limHtml);
      el.querySelector("#anThr").addEventListener("change", (e) => { st.thr = +e.target.value; ls.set("an.dupThr", st.thr); draw(); });
      el.querySelector("#anMix").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { st.view = b.dataset.v; ls.set("an.mixView", st.view); draw(); } });
      el.querySelector("#anMoney").addEventListener("change", (e) => { st.money = Math.max(0, +e.target.value || 0); ls.set("an.money", st.money); draw(); });
      el.querySelectorAll("[data-t]").forEach((inp) => inp.addEventListener("change", async () => {
        const k = st.view === "asset" ? "asset" : "cap";
        targets = { ...(targets || {}), [k]: { ...((targets || {})[k] || {}), [inp.dataset.t]: inp.value === "" ? null : Math.max(0, +inp.value) } };
        await ad.setSetting("targets", targets); draw();
      }));
      el.querySelectorAll("[data-l]").forEach((inp) => inp.addEventListener("change", async () => {
        limits = { ...limits, [inp.dataset.l]: Math.max(0, +inp.value || 0) };
        await ad.setSetting("limits", limits); draw();
      }));
    };
    draw();
  };

  // ---------------------------------------------------------------- Goals
  V.goals = async function (el, ad) {
    el.innerHTML = `<div class="an-card muted">Loading…</div>`;
    const [D, S] = await Promise.all([load(ad, { needSeries: false }), ad.getSettings()]);
    let goals = Array.isArray(S.goals) ? S.goals : [];
    const today = ad.today;
    const scopeVal = (sc) => D.live.filter((h) => sc === "all" || h.kind === sc).reduce((s, h) => s + h.value, 0);
    const sipOf = (sc) => {  // average monthly money put in over the last 12 months
      const from = A().minusYears(today, 1);
      const f = A().flows(D.hs.filter((h) => sc === "all" || h.kind === sc)).filter(([d]) => d > from);
      return Math.max(0, -f.reduce((s, x) => s + x[1], 0) / 12);
    };
    const xirr = A().xirr([...A().flows(D.hs), [today, scopeVal("all")]]);
    const draw = (editing = null) => {
      const items = goals.map((g2, i) => {
        const years = Math.max(0.1, (Date.parse(g2.date + "-12-31") - Date.parse(today)) / (365.25 * 864e5));
        const cur = scopeVal(g2.scope) * (g2.share ?? 100) / 100, rate = (g2.rate ?? 12) / 100, step = (g2.stepUp ?? 0) / 100;
        const fv = A().goalFV(cur, g2.sip, years, rate, step), need = A().goalSip(cur, g2.target, years, rate, step), needRate = A().goalRate(cur, g2.sip, g2.target, years, step);
        const prog = fv / g2.target;
        return `<div class="an-card an-goal"><div class="an-h"><h3>${esc(g2.name)}</h3><span class="muted">${short(g2.target)} by ${esc(g2.date)} · ${years.toFixed(1)} years</span></div>
          <div class="an-row"><span class="an-name">On track for<small>at ${pct(rate, false, 0)} a year with ${inr(g2.sip)}/month${step ? ` (+${pct(step, false, 0)} a year)` : ""}</small></span>${bar(prog, prog >= 1 ? "var(--up)" : prog >= 0.75 ? "var(--accent)" : "var(--down)")}<b class="${prog >= 1 ? "up" : "down"}">${short(fv)}</b></div>
          <div class="an-kv"><span>Counted now</span><b>${short(cur)}</b><span>Monthly SIP needed</span><b>${need == null ? "—" : inr(need)}</b>
            <span>Return needed with your SIP</span><b>${needRate == null ? "over 100%" : pct(needRate, false)}</b><span>${prog >= 1 ? "Surplus" : "Shortfall"}</span><b class="${prog >= 1 ? "up" : "down"}">${short(Math.abs(fv - g2.target))}</b></div>
          <div class="an-scen">${[8, 10, 12, 15].map((r) => { const v = A().goalFV(cur, g2.sip, years, r / 100, step); return `<span class="${v >= g2.target ? "up" : ""}">at ${r}%: <b>${short(v)}</b></span>`; }).join("")}</div>
          <div class="an-ctl"><button class="an-btn" data-edit="${i}">Edit</button><button class="an-btn" data-del="${i}">Delete</button></div></div>`;
      }).join("");
      const g0 = editing != null ? goals[editing] : null;
      const sc = g0?.scope || "all";
      const form = `<div class="an-card"><h3>${g0 ? "Edit goal" : "Add a goal"}</h3><form id="anGoal" class="an-form">
          <label>Name<input name="name" required value="${esc(g0?.name || "")}" placeholder="e.g. Retirement"></label>
          <label>Target amount (₹)<input name="target" type="number" min="1" step="any" required value="${g0?.target ?? ""}" placeholder="e.g. 20000000"></label>
          <label>By year<input name="date" type="number" min="${today.slice(0, 4)}" max="2100" required value="${g0?.date ?? +today.slice(0, 4) + 10}"></label>
          <label>Count<select name="scope">${[["all", "Whole portfolio"], ["mf", "Mutual funds only"], ["stock", "Stocks only"]].map(([v, l]) => `<option value="${v}" ${sc === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
          <label>Share of that money for this goal (%)<input name="share" type="number" min="0" max="100" value="${g0?.share ?? 100}"></label>
          <label>Monthly SIP (₹)<input name="sip" type="number" min="0" step="any" value="${g0?.sip ?? Math.round(sipOf(sc) / 100) * 100}"></label>
          <label>Raise SIP each year by (%)<input name="stepUp" type="number" min="0" max="50" step="any" value="${g0?.stepUp ?? 0}"></label>
          <label>Expected return (% a year)<input name="rate" type="number" min="0" max="40" step="0.5" value="${g0?.rate ?? 12}"></label>
          <div class="an-ctl"><button class="an-btn primary" type="submit">${g0 ? "Save" : "Add goal"}</button>${g0 ? `<button class="an-btn" type="button" id="anCancel">Cancel</button>` : ""}</div></form>
        <p class="an-note">The SIP starts as your average monthly investing over the last 12 months (${inr(sipOf(sc))}). Your portfolio's XIRR so far is ${pct(xirr, false)}; 10–12% is a common long-term assumption for Indian equity. Projections, not promises.</p></div>`;
      el.innerHTML = (items || `<div class="an-card muted">No goals yet. Add one below.</div>`) + form;
      el.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => { if (!confirm("Delete this goal?")) return; goals.splice(+b.dataset.del, 1); await ad.setSetting("goals", goals); draw(); }));
      el.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => { draw(+b.dataset.edit); el.querySelector("#anGoal").scrollIntoView({ behavior: "smooth" }); }));
      el.querySelector("#anCancel")?.addEventListener("click", () => draw());
      el.querySelector("#anGoal").addEventListener("submit", async (e) => {
        e.preventDefault();
        const f = new FormData(e.target), v = (k) => +f.get(k) || 0;
        const g2 = { name: String(f.get("name")).trim(), target: v("target"), date: String(v("date")), scope: f.get("scope"), share: v("share"), sip: v("sip"), stepUp: v("stepUp"), rate: v("rate") };
        if (editing != null) goals[editing] = g2; else goals.push(g2);
        await ad.setSetting("goals", goals); ad.toast(editing != null ? "Goal saved" : "Goal added"); draw();
      });
    };
    draw();
  };

  // ---------------------------------------------------------------- Watchlist (+ dip / target alerts)
  //   ad.watchList() -> instruments; ad.search(q) -> [{kind, symbol, name, price}]; ad.watchAdd(item); ad.watchRemove(id)
  //   ad.rules() -> [{id, instrument_id, kind, value}]; ad.addRule(iid, kind, value, price); ad.deleteRule(id)
  V.watchlist = async function (el, ad) {
    el.innerHTML = `<div class="an-card muted">Loading your watchlist…</div>`;
    const today = ad.today;
    const KIND = { below: "Price falls to", above: "Price rises to", dip: "Falls % below its 52-week high" };
    let items = await ad.watchList(), rules = await ad.rules(), series = { mf: {}, stock: {}, stockFreq: "W" };
    const loadSeries = async () => {
      series = await ad.series([...new Set(items.filter((i) => i.kind === "mf").map((i) => i.symbol))], [...new Set(items.filter((i) => i.kind === "stock").map((i) => i.symbol))]);
    };
    const draw = () => {
      const rows = items.map((it) => {
        const s = (it.kind === "mf" ? series.mf[it.symbol] : series.stock[it.symbol]) || [];
        const w = A().week52(s, it.price, today);
        const ret = (y) => { const p0 = s.length ? A().on(s, A().minusYears(today, y)) : null; return p0 && it.price && s[0][0] <= A().addDays(A().minusYears(today, y), 7) ? (y > 1 ? (it.price / p0) ** (1 / y) - 1 : it.price / p0 - 1) : null; };
        const day = it.prev_close ? it.price / it.prev_close - 1 : null;
        const rs = rules.filter((r) => r.instrument_id === it.id && r.kind !== "move");
        return `<div class="an-card an-watch">
          <div class="an-h"><h3>${nm(it.name)}</h3><span class="muted">${it.kind === "mf" ? "Fund" : esc(it.symbol)}</span></div>
          <div class="an-kv"><span>CMP</span><b class="cmp">${it.price == null ? "—" : it.price.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</b>
            <span>Today</span><b class="${cls(day)}">${pct(day, true, 2)}</b>
            <span>1Y</span><b class="${cls(ret(1))}">${pct(ret(1))}</b><span>3Y p.a.</span><b class="${cls(ret(3))}">${pct(ret(3))}</b>
            <span>52-week high</span><b>${w ? w.high.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : "—"}</b><span>Below the high</span><b class="${w && w.fromHigh < -0.1 ? "down" : ""}">${w ? pct(w.fromHigh) : "—"}</b></div>
          ${rs.length ? `<div class="an-rules">${rs.map((r) => `<span class="an-pill">🔔 ${r.kind === "dip" ? `${r.value}% below 52-week high` : `${r.kind === "below" ? "falls to" : "rises to"} ${r.value}`}
            <button data-delrule="${r.id}" title="Remove alert">✕</button></span>`).join("")}</div>` : ""}
          <form class="an-ctl" data-rule="${it.id}"><select name="kind">${Object.entries(KIND).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
            <input name="value" type="number" step="any" min="0" required placeholder="${it.price ? (it.price * 0.9).toFixed(0) : "value"}" style="width:110px">
            <button class="an-btn" type="submit">Add alert</button><button class="an-btn" type="button" data-remove="${it.id}">Remove from watchlist</button></form>
        </div>`;
      }).join("");
      el.innerHTML = `<div class="an-card"><h3>Add to your watchlist</h3>
          <div class="an-ctl"><input id="anQ" type="search" placeholder="Search a stock or fund…" autocomplete="off" style="max-width:none;flex:1;min-width:200px"></div>
          <div id="anRes"></div>
          <p class="an-note">Watchlist items get daily prices, can have alerts, and are rated next to your holdings in “Rate my funds” / “Rate stocks” (marked 👀), so you can compare before you buy.
            Buying one moves it to your holdings. ${ad.alertsNote || ""}</p></div>
        ${rows || `<div class="an-card muted">Nothing on your watchlist yet.</div>`}`;
      let t = 0;
      el.querySelector("#anQ").addEventListener("input", (e) => {
        clearTimeout(t);
        const q = e.target.value.trim();
        t = setTimeout(async () => {
          const box = el.querySelector("#anRes");
          if (q.length < 2) { box.innerHTML = ""; return; }
          const res = (await ad.search(q)).filter((r) => r.symbol).slice(0, 12);
          box.innerHTML = res.map((r, i) => `<div class="an-row an-pick" data-i="${i}"><span class="an-name">${esc(r.name)}<small>${r.kind === "mf" ? "Fund" : "Stock"} · ${esc(r.symbol)}</small></span><span></span><button class="an-btn">+ Watch</button></div>`).join("") || `<p class="muted">No match.</p>`;
          box.querySelectorAll(".an-pick").forEach((row) => row.querySelector("button").addEventListener("click", async () => {
            try { await ad.watchAdd(res[+row.dataset.i]); ad.toast("Added to your watchlist"); items = await ad.watchList(); await loadSeries(); draw(); }
            catch (err) { ad.toast(err.message || String(err)); }
          }));
        }, 300);
      });
      el.querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", async () => {
        if (!confirm("Remove it from your watchlist (and its alerts)?")) return;
        await ad.watchRemove(+b.dataset.remove); items = await ad.watchList(); rules = await ad.rules(); draw();
      }));
      el.querySelectorAll("[data-delrule]").forEach((b) => b.addEventListener("click", async () => { await ad.deleteRule(+b.dataset.delrule); rules = await ad.rules(); draw(); }));
      el.querySelectorAll("form[data-rule]").forEach((f) => f.addEventListener("submit", async (e) => {
        e.preventDefault();
        const id = +f.dataset.rule, it = items.find((x) => x.id === id), kind = f.kind.value, value = +f.value.value;
        try { await ad.addRule(id, kind, value, it?.price); ad.toast("Alert added"); rules = await ad.rules(); draw(); }
        catch (err) { ad.toast(err.message || String(err)); }
      }));
    };
    draw();
    if (items.length) { await loadSeries(); draw(); }
  };

  // ------------------------------------------------------------ Suggestions
  //   ad.suggestData()      -> {data: suggestions.json, prices: {SYM: price}, priceDate}
  //   ad.shareholding(syms) -> {SYM: {fii, dii, prom, pledge, *_prev, q, q_prev}}  (null: not available here)
  //   ad.fundRank()         -> fundrank.json;  ad.fundWeights() -> {weights, missing}
  V.suggestions = async function (el, ad, force = false) {
    el.innerHTML = `<div class="an-card muted">Loading the screen: company results for ~750 companies, today's prices and fund returns…</div>`;
    const st = Object.assign({ cap: "all", tier: "good", multi: false, hideHeld: false }, ls.get("an.sug", {}));
    const save = () => ls.set("an.sug", st);
    let base, fr = null, fw = null, p;
    try {
      [base, p] = await Promise.all([ad.suggestData(force), ad.portfolio()]);
    } catch (e) {
      el.innerHTML = `<div class="an-card">Couldn't load the screen: ${esc(e.message || e)}</div>`;
      return;
    }
    try { [fr, fw] = await Promise.all([ad.fundRank(), ad.fundWeights()]); } catch (e) { fr = null; }
    const live = p.holdings.filter((h) => h.units > 1e-9 || h.value > 0);
    const held = new Set(live.filter((h) => h.kind === "stock" && h.symbol).map((h) => h.symbol.replace(/\.(NS|BO)$/, "")));
    const heldFunds = new Set(live.filter((h) => h.kind === "mf" && h.symbol).map((h) => h.symbol));
    const shp = { ...(base.data.shp || {}) };
    let shpState = ad.shareholding ? "loading" : "none";
    const f1 = (v, dp = 1) => (v == null || !isFinite(v) ? "—" : v.toFixed(dp));
    const pp = (v) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)} pts`);
    const CAPL = { large: "Large cap", mid: "Mid cap", small: "Small cap", micro: "Micro cap" };
    const draw = () => {
      const res = A().suggest(base.data, base.prices || {}, shp, held);
      let list = res.picks.filter((r) => (st.tier === "strong" ? r.tier === "strong" : true) && (st.cap === "all" || r.cap === st.cap)
        && (!st.multi || r.multi) && (!st.hideHeld || !r.held));
      const strongN = res.picks.filter((r) => r.tier === "strong").length;
      const card1 = (r) => {
        const h = r.h, q = r.q;
        return `<div class="an-card an-sug">
          <div class="an-h"><h3>${esc(String(r.name).replace(/ (Ltd|Limited)\.?$/i, ""))}</h3>
            <span><span class="an-sc an-${r.tier}">${r.score}</span> <b>${r.tier === "strong" ? "Strong candidate" : "Worth a look"}</b></span></div>
          <div class="an-sub">${esc(r.sym)} · ${esc(r.ind || "")} · ${CAPL[r.cap] || ""}${r.multi ? ` · <span class="an-pill an-rocket">🚀 Multibagger profile</span>` : ""}${r.held ? ` · <span class="an-pill">You hold this</span>` : ""}</div>
          <div class="an-kv an-kv6">
            <span>CMP</span><b class="cmp">${r.price.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</b>
            <span>P/E (industry)</span><b>${f1(r.pe)} <small>(${f1(r.indPe)})</small></b>
            <span>PEG</span><b class="${r.peg <= 1 ? "up" : ""}">${f1(r.peg, 2)}</b>
            <span>Profit 3Y p.a.</span><b class="up">${pct(r.ni_cagr, false, 0)}</b>
            <span>Sales 3Y p.a.</span><b class="up">${pct(r.rev_cagr, false, 0)}</b>
            <span>ROE</span><b>${pct(r.roe, false, 0)}</b>
            <span>Debt / equity</span><b>${r.fin ? "n/a (lender)" : f1(r.de, 2)}</b>
            <span>Latest qtr profit</span><b class="${cls(r.qv)}" title="${q?.yoy != null ? "vs the same quarter a year ago" : "vs last year's average quarter"}">${r.qv != null ? pct(r.qv, true, 0) + (q?.yoy == null ? "*" : "") : "—"}</b>
            <span>FII change</span><b class="${cls(r.dF)}">${h ? pp(r.dF) : shpState === "loading" ? "…" : "—"}</b>
            <span>DII change</span><b class="${cls(r.dD)}">${h ? pp(r.dD) : shpState === "loading" ? "…" : "—"}</b>
            <span>Promoter change</span><b class="${cls(r.dP)}">${h ? pp(r.dP) : shpState === "loading" ? "…" : "—"}</b>
            <span>Promoter pledge</span><b class="${h?.pledge > 0 ? "down" : ""}">${h ? `${f1(h.pledge)}%` : shpState === "loading" ? "…" : "—"}</b></div>
          <div class="an-scoreparts">${[["Growth", r.parts.growth, 35], ["Quality", r.parts.quality, 30], ["Price", r.parts.value, 25], ["Institutions & promoters", r.parts.people, 10]]
            .map(([l, v, m]) => `<span>${l} <b>${Math.round(v)}/${m}</b>${bar(v / m)}</span>`).join("")}</div>
          <div class="an-cols"><div><h4>Why it's here</h4><ul>${r.why.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>
            <div><h4>Risks</h4><ul class="an-risk">${r.risk.map((x) => `<li>${esc(x)}</li>`).join("") || "<li>No specific red flags in the numbers. Market risk still applies.</li>"}</ul></div></div>
          ${r.held ? "" : `<div class="an-ctl"><button class="an-btn" data-watch="${esc(r.sym)}">+ Add to watchlist</button></div>`}
        </div>`;
      };
      const pricey = res.pricey.slice(0, 12);
      const funds = fr && fw ? A().fundPicks(fr, fw.weights, fw.missing, heldFunds) : [];
      const fundHtml = funds.map((c) => `<div class="an-card"><div class="an-h"><h3>${esc(c.label)} funds</h3><span class="muted">${c.n} Direct plans ranked · ${esc(c.bench.name || "")}</span></div>
          ${c.heldCount >= 3 ? `<p class="an-note an-warn">You already hold ${c.heldCount} ${esc(c.label.toLowerCase())} funds. Another one adds little diversification: if you like one below, think of it as a replacement for your weakest, not an addition.</p>` : ""}
          ${c.picks.length ? c.picks.map((f) => `<div class="an-row an-fund"><span class="an-name">${esc(f.name)}<small>${esc(f.amc)}${f.held ? " · You hold this" : ""}</small>
              <ul>${f.why.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></span><span class="up">${pct(f.r5y, false)}<small>5Y p.a.</small></span></div>`).join("")
            : `<p class="muted">No fund in this category beats its index by a clear margin over both 5 and 3 years, so nothing to suggest.</p>`}</div>`).join("");
      const lo = Object.entries(base.data.left_out || {}).slice(0, 6).map(([k, v]) => `${v} ${esc(k)}`).join(" · ");
      el.innerHTML = `<div class="an-card"><div class="an-h"><h3>Suggestions</h3><button class="an-btn" id="sgRef">↻ Refresh</button></div>
          <p class="an-note">Every company in the Nifty 500 and Nifty Microcap 250 (${base.data.screened || base.data.universe} with results) is checked the way fund houses describe picking stocks
            (<b>Quality, Growth, Price</b>, as in Motilal Oswal's QGLP and the PEG / "growth at a reasonable price" style), plus <b>who is buying</b>: foreign and domestic institutions and promoters.</p>
          <div class="an-steps"><span><b>1 · Quality</b> profit every year, return on equity ≥ 15%, debt ≤ equity, ≥ 60% of profit as cash</span>
            <span><b>2 · Growth</b> profit ≥ 15% a year and sales ≥ 10% a year over 3 years, latest quarter not down sharply</span>
            <span><b>3 · Price</b> P/E ≤ ${A().SUGGEST.peMax}, PEG ≤ ${A().SUGGEST.pegMax}, compared with its industry</span>
            <span><b>4 · People</b> FII / DII / promoter stake changes; promoter pledges over ${A().SUGGEST.pledgeMax}% rule it out</span></div>
          <p class="an-note"><b>${base.data.stocks.length}</b> companies cleared steps 1 and 2. <b>${res.picks.length}</b> also scored ${A().SUGGEST.good}+ out of 100 after price and people (${strongN} at ${A().SUGGEST.strong}+).
            ${res.pricey.length} good businesses are left out because the price is too high right now${res.blocked.length ? `, ${res.blocked.length} because of promoter pledges` : ""}.</p>
          <div class="an-ctl an-chips" id="sgCap">${[["all", "All sizes"], ...Object.entries(CAPL)].map(([k, l]) => `<button class="${st.cap === k ? "on" : ""}" data-cap="${k}">${l}</button>`).join("")}</div>
          <div class="an-ctl"><label><select id="sgTier"><option value="good" ${st.tier === "good" ? "selected" : ""}>All suggestions</option><option value="strong" ${st.tier === "strong" ? "selected" : ""}>Strong only</option></select></label>
            <label class="an-chk"><input type="checkbox" id="sgMulti" ${st.multi ? "checked" : ""}> Only 🚀 multibagger profile</label>
            <label class="an-chk"><input type="checkbox" id="sgHeld" ${st.hideHeld ? "checked" : ""}> Hide stocks I own</label></div>
          ${shpState === "loading" ? `<p class="an-note">Reading the latest shareholding filings from NSE…</p>` : shpState === "none" ? `<p class="an-note">${Object.keys(shp).length ? `FII / DII / promoter figures are from the shareholding filings read when the list was built (${esc(base.data.built || "")}).`
            : "FII / DII / promoter changes aren't available in this version (NSE blocks websites); they're used in the Android and PC apps."}</p>` : ""}
        </div>
        ${list.length ? list.map(card1).join("") : `<div class="an-card"><h3>Nothing meets the bar${st.cap !== "all" || st.multi || st.tier === "strong" ? " with these filters" : " today"}</h3>
          <p class="an-note">No company passes every step right now${st.cap !== "all" || st.multi || st.tier === "strong" ? " in this selection. Try widening the filters" : ". That's a valid answer: it's better to wait than to buy something that doesn't qualify"}.</p></div>`}
        ${pricey.length ? `<div class="an-card"><h3>Good businesses, price too high for now</h3><p class="an-note">These pass Quality and Growth but fail on Price (P/E over ${A().SUGGEST.peMax} or PEG over ${A().SUGGEST.pegMax}). Ones to watch for a better price.</p>
          <div class="an-table an-5"><div class="an-tr an-th"><span>Company</span><span>Profit 3Y</span><span>P/E</span><span>PEG</span><span></span></div>
          ${pricey.map((r) => `<div class="an-tr"><span>${esc(String(r.name).replace(/ (Ltd|Limited)\.?$/i, ""))}<small> ${esc(r.sym)} · ${CAPL[r.cap] || ""}</small></span><span class="up">${pct(r.ni_cagr, false, 0)}</span><span>${f1(r.pe)}</span><span>${f1(r.peg, 2)}</span>
            <span>${r.held ? "You hold this" : `<button class="an-btn" data-watch="${esc(r.sym)}">+ Watch</button>`}</span></div>`).join("")}</div></div>` : ""}
        ${funds.length ? `<div class="an-card"><h3>Mutual funds worth a look</h3><p class="an-note">The best-ranked Direct plans in each category on your “Rate my funds” weights, shown only if they beat the category's index by at least 1.5 pts a year over 5 years and 1 pt over 3 years.</p></div>${fundHtml}` : ""}
        <div class="an-card"><p class="an-note"><b>How to use this:</b> it's a rules-based screen of published numbers, not investment advice, and I'm not a licensed adviser. A company that passes is a starting point for your own reading:
          its latest results, annual report, management commentary, and why the market is pricing it where it is. No screen can see fraud, a lost contract, or a change in management.
          Company results ${esc(base.data.source || "")} Screen built ${esc(base.data.built || "")}, prices ${esc(base.priceDate || "")}.${lo ? ` Left out at steps 1-2: ${lo}.` : ""}</p></div>`;
      el.querySelector("#sgRef").addEventListener("click", () => V.suggestions(el, ad, true));
      el.querySelector("#sgCap").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { st.cap = b.dataset.cap; save(); draw(); } });
      el.querySelector("#sgTier").addEventListener("change", (e) => { st.tier = e.target.value; save(); draw(); });
      el.querySelector("#sgMulti").addEventListener("change", (e) => { st.multi = e.target.checked; save(); draw(); });
      el.querySelector("#sgHeld").addEventListener("change", (e) => { st.hideHeld = e.target.checked; save(); draw(); });
      el.querySelectorAll("[data-watch]").forEach((b) => b.addEventListener("click", async () => {
        const c = base.data.stocks.find((x) => x.sym === b.dataset.watch);
        try { await ad.watchAdd({ kind: "stock", symbol: c.sym + ".NS", name: c.name }); b.textContent = "✓ Watching"; b.disabled = true; ad.toast("Added to your watchlist"); }
        catch (err) { ad.toast(err.message || String(err)); }
      }));
    };
    draw();
    if (ad.shareholding) {
      // filings only for the companies that pass on price (the ones that can be shown)
      const res = A().suggest(base.data, base.prices || {}, {}, held);
      const need = [...res.picks, ...res.low].map((r) => r.sym).filter((s) => !shp[s]);
      try {
        const got = need.length ? await ad.shareholding(need) : {};
        if (got) Object.assign(shp, got);
        shpState = got ? "done" : "none";
      } catch (e) { shpState = "none"; }
      draw();
    }
  };

  // ------------------------------------------------------------ Activity (latest transactions)
  //   ad.portfolio()          -> holdings incl. sold ones, each with .transactions
  //   ad.deleteTxn(id)        -> deletes one transaction (each app saves a backup first)
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dLong = (d) => { const [y, m, dd] = String(d).split("-"); return `${+dd} ${MON[+m - 1]} ${y}`; };
  const fu = (v, kind) => (v == null ? "—" : v.toLocaleString("en-IN", { maximumFractionDigits: kind === "mf" ? 3 : 2 }));
  const fp = (v) => (v == null ? "—" : "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: v < 100 ? 4 : 2 }));
  const ACT_CLS = { new: "buy", add: "buy", re: "buy", bonus: "buy", part: "sell", exit: "sell" };
  V.activity = async function (el, ad) {
    el.innerHTML = `<div class="an-card muted">Loading your transactions…</div>`;
    const all = A().activity((await ad.portfolio()).holdings);
    const st = { ...{ period: "30", side: "all", kind: "all", q: "" }, ...ls.get("an.act", {}) };
    const save = () => ls.set("an.act", { period: st.period, side: st.side, kind: st.kind });
    const PER = [["7", "7 days"], ["30", "30 days"], ["90", "3 months"], ["365", "1 year"], ["all", "All"]];
    const draw = () => {
      const from = st.period === "all" ? "" : new Date(Date.parse(ad.today) - (+st.period - 1) * 864e5).toISOString().slice(0, 10);
      const q = st.q.trim().toLowerCase();
      const rows = all.filter((r) => r.date >= from && (st.kind === "all" || r.kind === st.kind)
        && (st.side === "all" || (st.side === "buy" ? r.type === "BUY" : r.type === "SELL")) && (!q || r.name.toLowerCase().includes(q)));
      const buys = rows.filter((r) => r.type === "BUY"), sells = rows.filter((r) => r.type === "SELL");
      const sum = (l, f) => l.reduce((s, r) => s + f(r), 0);
      const cnt = (a) => new Set(rows.filter((r) => r.act === a).map((r) => r.hid)).size;
      const latest = all.find((r) => (st.kind === "all" || r.kind === st.kind) && (!q || r.name.toLowerCase().includes(q)));
      const days = [...new Set(rows.map((r) => r.date))];
      const rowHtml = (r) => `<div class="an-act">
          <span class="an-tag ${ACT_CLS[r.act]}">${A().ACT_LABEL[r.act]}</span>
          <div class="an-act-main"><b>${nm(r.name)}</b><small>${r.kind === "mf" ? "Fund" : "Stock"} · ${esc(r.account)}${r.note ? ` · ${esc(r.note)}` : ""}</small>
            <div class="an-act-line">${r.type === "BUY" ? "+" : "−"}${fu(r.units, r.kind)} units @ ${fp(r.price)} = <b>${inr(r.amount)}</b></div>
            <small>Units ${fu(r.before, r.kind)} → ${fu(r.after, r.kind)}${r.avgAfter != null ? ` · avg cost now ${fp(r.avgAfter)}` : ""}${r.gain != null ? ` · <span class="${cls(r.gain)}">${signed(r.gain)} ${r.gain >= 0 ? "profit" : "loss"} booked</span>` : ""}</small></div>
          <button class="an-btn an-del" data-del="${r.id}" title="Delete this transaction">Delete</button></div>`;
      el.innerHTML = `<div class="an-card"><div class="an-h"><h3>Latest activity</h3><span class="muted">${all.length} transactions in all</span></div>
          <div class="an-ctl an-chips" id="actPer">${PER.map(([k, l]) => `<button class="${st.period === k ? "on" : ""}" data-p="${k}">${l}</button>`).join("")}</div>
          <div class="an-ctl"><label><select id="actSide"><option value="all">Bought &amp; sold</option><option value="buy" ${st.side === "buy" ? "selected" : ""}>Only bought</option><option value="sell" ${st.side === "sell" ? "selected" : ""}>Only sold</option></select></label>
            <label><select id="actKind"><option value="all">Funds &amp; stocks</option><option value="mf" ${st.kind === "mf" ? "selected" : ""}>Only funds</option><option value="stock" ${st.kind === "stock" ? "selected" : ""}>Only stocks</option></select></label>
            <label><input type="search" id="actQ" placeholder="Search name" value="${esc(st.q)}"></label></div>
          ${rows.length ? `<div class="an-kv"><span>Bought</span><b class="up">${short(sum(buys, (r) => r.amount))}<small> · ${buys.length}</small></b>
            <span>Sold</span><b class="down">${short(sum(sells, (r) => r.amount))}<small> · ${sells.length}</small></b>
            <span>Net put in</span><b>${short(sum(buys, (r) => r.amount) - sum(sells, (r) => r.amount))}</b>
            <span>Profit booked</span><b class="${cls(sum(sells, (r) => r.gain || 0))}">${sells.length ? signed(sum(sells, (r) => r.gain || 0)) : "—"}</b></div>
          <p class="an-note">${[["new", "new holding"], ["add", "added to"], ["re", "bought again"], ["part", "partly sold"], ["exit", "fully sold"]].map(([a, l]) => [cnt(a), l]).filter(([n]) => n).map(([n, l]) => `${n} ${l}`).join(" · ")}</p>` : ""}
        </div>
        ${rows.length ? days.map((d) => `<div class="an-card"><h4 class="an-day">${dLong(d)}</h4>${rows.filter((r) => r.date === d).map(rowHtml).join("")}</div>`).join("")
          : `<div class="an-card"><p>No transactions${st.period === "all" ? "" : ` in the last ${PER.find(([k]) => k === st.period)[1]}`}${st.side !== "all" || st.kind !== "all" || q ? " with these filters" : ""}.</p>
            ${latest && st.period !== "all" ? `<p class="an-note">The latest one was on ${dLong(latest.date)} (${nm(latest.name)}). <button class="an-btn" id="actAll">Show all</button></p>` : ""}</div>`}
        <div class="an-card"><p class="an-note"><b>Delete</b> is for entries that didn't actually happen, like a failed SIP instalment or a cancelled order. Units, average cost and returns are recalculated straight away.
          A backup is saved before each delete, so you can get it back from ${esc(ad.backupWhere || "Backups")}. To change the units or price instead, open the holding and edit the transaction.</p></div>`;
      const $ = (s) => el.querySelector(s);
      $("#actPer").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { st.period = b.dataset.p; save(); draw(); } });
      $("#actSide").addEventListener("change", (e) => { st.side = e.target.value; save(); draw(); });
      $("#actKind").addEventListener("change", (e) => { st.kind = e.target.value; save(); draw(); });
      $("#actQ").addEventListener("change", (e) => { st.q = e.target.value; draw(); });
      $("#actAll")?.addEventListener("click", () => { st.period = "all"; save(); draw(); });
      el.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
        const r = all.find((x) => x.id === +b.dataset.del);
        if (!r) return;
        const last = !all.some((x) => x.hid === r.hid && x.id !== r.id);
        if (!confirm(`Delete this transaction?\n\n${String(r.name).split(" - ")[0]}\n${r.type === "BUY" ? "Bought" : "Sold"} ${fu(r.units, r.kind)} units @ ${fp(r.price)} on ${dLong(r.date)} (${inr(r.amount)}, ${r.account})` +
          `\n\n${last ? "It's the only transaction for this holding, so the holding is removed too.\n\n" : ""}A backup is saved first.`)) return;
        b.disabled = true; b.textContent = "Deleting…";
        try { await ad.deleteTxn(r.id); ad.toast("Transaction deleted"); await V.activity(el, ad); }
        catch (e) { b.disabled = false; b.textContent = "Delete"; ad.toast(e.message || String(e)); }
      }));
    };
    draw();
  };

  g.AnalyticsView = V;
})(globalThis);
