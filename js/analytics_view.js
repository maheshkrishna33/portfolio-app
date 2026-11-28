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

  g.AnalyticsView = V;
})(globalThis);
