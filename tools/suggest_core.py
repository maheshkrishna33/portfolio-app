"""Stock-suggestion screen: the company numbers behind the "Suggestions" tab.

Shared by the website's daily job (tools/build_data.py) and the PC app (copied there by
sync-shared.ps1, edit it here). It publishes only market data, never anyone's holdings.

The method follows the quality + growth + price approach fund houses describe in their own
literature (for example Motilal Oswal's "QGLP" and the PEG / "growth at a reasonable price"
style many mid- and small-cap managers use):

  Quality   profitable every year, return on equity >= 15 %, low debt, profits turn into cash
  Growth    profit growing >= 15 % a year over 3 years, sales >= 10 % a year, latest quarter not falling
  Price     price-to-earnings compared with the profit growth (PEG) and with the stock's industry
  People    foreign / domestic institutions and promoters buying or selling, promoter pledges

This file does the company-number part (Quality + Growth) for every Nifty 500 + Microcap 250
company and keeps only the ones that pass. The price and people parts change daily, so the apps
work them out with the live price and the latest shareholding filings (Analytics.suggest).

Company numbers: Yahoo Finance (from companies' annual and quarterly results).
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import statistics
import time
from concurrent.futures import ThreadPoolExecutor

import requests

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
      "Accept": "*/*", "Accept-Language": "en-US,en;q=0.9"}
TS = "https://query2.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{sym}?type={types}&period1={p1}&period2={p2}"
TYPES = ["annualNetIncome", "annualTotalRevenue", "annualStockholdersEquity", "annualTotalDebt", "annualOperatingCashFlow",
         "annualDilutedEPS", "quarterlyNetIncome", "quarterlyTotalRevenue", "quarterlyDilutedEPS"]
FINANCIAL = re.compile(r"financial", re.I)  # banks / NBFCs / insurers: debt and cash flow mean something else

# the bar a company must clear (company numbers only; price and holdings are checked in the app)
GATE = {"ni_cagr": 0.15, "rev_cagr": 0.10, "roe": 0.15, "roe_fin": 0.13, "roe_avg": 0.12,
        "de_max": 1.0, "cash_min": 0.6, "q_drop": -0.15}


def fetch(sym: str, session=None, tries: int = 3) -> dict | None:
    """{type: [[iso, value], ...]} ascending, or None"""
    now = int(time.time())
    url = TS.format(sym=sym, types=",".join(TYPES), p1=now - 6 * 366 * 86400, p2=now + 86400)
    s = session or requests
    for i in range(tries):
        try:
            r = s.get(url, headers=UA, timeout=30)
            if r.status_code == 200:
                out = {}
                for x in (r.json().get("timeseries") or {}).get("result") or []:
                    t = (x.get("meta") or {}).get("type", [None])[0]
                    if t:
                        out[t] = sorted([v["asOfDate"], v["reportedValue"]["raw"]] for v in (x.get(t) or []) if v and v.get("reportedValue"))
                return out
            if r.status_code == 404:
                return None
        except Exception:
            pass
        time.sleep(2 * (i + 1))
    return None


def _cagr(a, b, years):
    return (b / a) ** (1 / years) - 1 if a and b and a > 0 and b > 0 else None


def _days(a: str, b: str) -> int:
    return (dt.date.fromisoformat(b) - dt.date.fromisoformat(a)).days


def metrics(raw: dict, industry: str, today: dt.date) -> dict | None:
    """Company numbers from the raw results, or None if there aren't 4 years of them."""
    ni = raw.get("annualNetIncome") or []
    if len(ni) < 4:
        return None
    ni = ni[-4:]
    fy = ni[-1][0]
    if _days(fy, today.isoformat()) > 550:  # no annual result for well over a year: data is stale
        return None
    ann = lambda k: {d: v for d, v in (raw.get(k) or [])}
    rev, eq, debt, ocf, eps = (ann(k) for k in ("annualTotalRevenue", "annualStockholdersEquity", "annualTotalDebt",
                                                  "annualOperatingCashFlow", "annualDilutedEPS"))
    years = [d for d, _ in ni]
    niv = [v for _, v in ni]
    revv = [rev.get(d) for d in years]
    fin = bool(FINANCIAL.search(industry or ""))
    m = {"fy": fy, "fin": fin, "ni": [round(v / 1e7, 1) for v in niv],  # ₹ crore
         "rev": [round(v / 1e7, 1) if v else None for v in revv]}
    m["ni_cagr"] = _cagr(niv[0], niv[-1], 3)
    m["rev_cagr"] = _cagr(revv[0], revv[-1], 3) if None not in (revv[0], revv[-1]) else None
    m["loss_year"] = any(v <= 0 for v in niv)
    m["down_years"] = sum(1 for a, b in zip(niv, niv[1:]) if b < a)
    e = [eq.get(d) for d in years]
    roes = [niv[i] / ((e[i] + e[i - 1]) / 2) for i in range(1, 4) if e[i] and e[i - 1] and e[i] + e[i - 1] > 0]
    m["roe"] = roes[-1] if roes else None
    m["roe_avg"] = sum(roes) / len(roes) if roes else None
    m["de"] = (debt.get(fy) or 0) / e[-1] if e[-1] and e[-1] > 0 and not fin else None
    m["debt"] = [round((debt.get(d) or 0) / 1e7, 1) for d in years] if not fin else None
    o = [ocf.get(d) for d in years[1:]]
    m["cash"] = (sum(o) / sum(niv[1:])) if not fin and None not in o and sum(niv[1:]) > 0 else None
    # latest quarter vs the same quarter a year earlier
    q = raw.get("quarterlyNetIncome") or []
    qr = {d: v for d, v in (raw.get("quarterlyTotalRevenue") or [])}
    m["q"] = None
    if q and _days(q[-1][0], today.isoformat()) <= 200:
        last = q[-1]
        yago = next((x for x in q if 330 <= _days(x[0], last[0]) <= 400), None)
        m["q"] = {"date": last[0], "ni": round(last[1] / 1e7, 1),
                  "yoy": (last[1] / yago[1] - 1) if yago and yago[1] > 0 else None,
                  "rev_yoy": (qr[last[0]] / qr[yago[0]] - 1) if yago and qr.get(last[0]) and qr.get(yago[0]) else None,
                  # when the year-ago quarter is missing: latest quarter vs the last full year's average quarter
                  "run": (last[1] * 4 / niv[-1] - 1) if last[0] > fy and niv[-1] > 0 else None}
    # earnings per share for the last 12 months (for the P/E): the last 4 quarters if they are all
    # there, else the last full year. Checked against the annual figure, so a split that Yahoo has
    # applied to one but not the other can't produce a nonsense P/E.
    qe = raw.get("quarterlyDilutedEPS") or []
    eps_fy = eps.get(fy)
    ttm = None
    if len(qe) >= 4 and _days(qe[-4][0], qe[-1][0]) <= 290 and _days(qe[-1][0], today.isoformat()) <= 200:
        ttm = sum(v for _, v in qe[-4:])
    if ttm and eps_fy and eps_fy > 0 and not 0.4 <= ttm / eps_fy <= 2.5:
        ttm = None  # quarterly and annual EPS disagree too much (share split?): use neither
        eps_fy = None
    m["eps"] = round(ttm if ttm else eps_fy, 4) if (ttm or eps_fy) else None
    m["eps_basis"] = "last 4 quarters" if ttm else "last financial year"
    for k in ("ni_cagr", "rev_cagr", "roe", "roe_avg", "de", "cash"):
        if m[k] is not None:
            m[k] = round(m[k], 4)
    if m["q"]:
        for k in ("yoy", "rev_yoy", "run"):
            if m["q"][k] is not None:
                m["q"][k] = round(m["q"][k], 4)
    return m


def passes(m: dict) -> tuple[bool, str]:
    """Quality + growth bar (company numbers only). -> (ok, why not)"""
    g = GATE
    if m["loss_year"]:
        return False, "made a loss in the last 4 years"
    if m["ni_cagr"] is None or m["ni_cagr"] < g["ni_cagr"]:
        return False, "profit growth below 15% a year"
    if m["rev_cagr"] is None or m["rev_cagr"] < g["rev_cagr"]:
        return False, "sales growth below 10% a year"
    if m["roe"] is None or m["roe"] < (g["roe_fin"] if m["fin"] else g["roe"]) or (m["roe_avg"] or 0) < g["roe_avg"]:
        return False, "return on equity too low"
    if not m["fin"]:
        if m["de"] is None or m["de"] > g["de_max"]:
            return False, "too much debt"
        if m["cash"] is None or m["cash"] < g["cash_min"]:
            return False, "profits not turning into cash"
    qc = m["q"] and (m["q"]["yoy"] if m["q"]["yoy"] is not None else m["q"]["run"])
    if qc is not None and qc is not False and qc < g["q_drop"]:
        return False, "latest quarter's profit fell sharply"
    if not m["eps"] or m["eps"] <= 0:
        return False, "no reliable earnings per share"
    return True, ""


def screen(universe: dict, prices: dict, *, cache_dir: str | None = None, max_age_days: int = 3,
           max_fetch: int = 800, today: dt.date | None = None, log=print, r1y: dict | None = None) -> dict:
    """universe {SYMBOL: {"cap": large|mid|small|micro, "ind": industry, "name": str}}
    prices {SYMBOL: close}. Results are cached per company in cache_dir (they change quarterly)."""
    today = today or dt.date.today()
    if cache_dir:
        os.makedirs(cache_dir, exist_ok=True)

    def cached(sym):
        if not cache_dir:
            return None
        try:
            with open(os.path.join(cache_dir, sym + ".json"), encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return None

    raws, todo = {}, []
    for sym in universe:
        c = cached(sym)
        if c:
            raws[sym] = c.get("raw")
        if not c or _days(c.get("t", "2000-01-01"), today.isoformat()) >= max_age_days:
            todo.append(sym)
    todo = todo[:max_fetch]
    if todo:
        log(f"  Suggestions: fetching company results for {len(todo)} of {len(universe)} companies…")
        s = requests.Session()
        ok = 0

        def one(sym):
            return sym, fetch(sym + ".NS", s)

        with ThreadPoolExecutor(6) as ex:
            for sym, raw in ex.map(one, todo):
                if raw is None:
                    continue
                ok += 1
                raws[sym] = raw
                if cache_dir:
                    with open(os.path.join(cache_dir, sym + ".json"), "w", encoding="utf-8") as f:
                        json.dump({"t": today.isoformat(), "raw": raw}, f, separators=(",", ":"))
        log(f"    got {ok}/{len(todo)}")

    rows, pe_by_ind, why = [], {}, {}
    for sym, u in universe.items():
        raw = raws.get(sym)
        if not raw:
            why["no data"] = why.get("no data", 0) + 1
            continue
        m = metrics(raw, u.get("ind", ""), today)
        if not m:
            why["under 4 years of results"] = why.get("under 4 years of results", 0) + 1
            continue
        px = prices.get(sym)
        if px and m["eps"] and m["eps"] > 0:
            pe_by_ind.setdefault(u.get("ind") or "Other", []).append(px / m["eps"])
        ok, reason = passes(m)
        if not ok:
            why[reason] = why.get(reason, 0) + 1
            continue
        rows.append({"sym": sym, "name": u.get("name") or sym, "cap": u.get("cap"), "ind": u.get("ind"),
                     "price": px, "r1y": (r1y or {}).get(sym), **m})
    ind_pe = {k: round(statistics.median(v), 1) for k, v in pe_by_ind.items() if len(v) >= 3}
    log(f"  Suggestions: {len(rows)} of {len(universe)} companies pass the quality + growth bar")
    return {"built": today.isoformat(), "universe": len(universe), "screened": sum(1 for s in universe if raws.get(s)),
            "gate": GATE, "left_out": dict(sorted(why.items(), key=lambda x: -x[1])), "ind_pe": ind_pe, "stocks": rows,
            "source": "Company results: Yahoo Finance. Index lists: NSE Indices."}


# ---------------------------------------------------------------- holdings filings (NSE)
NSE_HDR = {**UA, "Referer": "https://www.nseindia.com/"}
MASTER = "https://www.nseindia.com/api/corporate-share-holdings-master?index=equities&symbol={sym}"
_QE = ("31-MAR", "30-JUN", "30-SEP", "31-DEC")


def _xpct(xml: str, ctx: str, tag: str = "ShareholdingAsAPercentageOfTotalNumberOfShares"):
    m = re.search(r"<in-bse-shp:" + tag + r'\b[^>]*contextRef="' + ctx + r'"[^>]*>([^<]+)<', xml)
    try:
        return round(float(m.group(1)) * 100, 2) if m else None
    except ValueError:
        return None


def filing_values(xml: str) -> list:
    """[fii %, dii %, promoter shares pledged as % of promoter shares]"""
    return [_xpct(xml, "InstitutionsForeign_ContextI"), _xpct(xml, "InstitutionsDomestic_ContextI"),
            _xpct(xml, "ShareholdingOfPromoterAndPromoterGroup_ContextI", "EncumberedShareUnderPledgedAsPercentageOfTotalNumberOfShares") or 0.0]


def holdings(symbols: list[str], cache: dict, log=print, workers: int = 4) -> dict:
    """{SYMBOL: {fii, dii, prom, pledge, fii_prev, dii_prev, prom_prev, q, q_prev}} from the last two
    quarterly shareholding filings. cache {xbrl url: filing_values} is updated in place."""
    out = {}
    s = requests.Session()
    s.headers.update(NSE_HDR)
    try:
        s.get("https://www.nseindia.com/", timeout=30)
    except Exception as e:
        log(f"  NSE unreachable: {e}")
        return out

    def one(sym):
        try:
            r = s.get(MASTER.format(sym=requests.utils.quote(sym)), timeout=30)
            if r.status_code != 200:
                return sym, None
            seen, q = set(), []
            for x in r.json() or []:
                d = (x.get("date") or "").upper()
                if d[:6] in _QE and d not in seen and x.get("xbrl"):
                    seen.add(d)
                    q.append((dt.datetime.strptime(d.title(), "%d-%b-%Y").date(), x))
            q.sort(key=lambda t: t[0], reverse=True)
            if len(q) < 2:
                return sym, None
            vals = []
            for _, x in q[:2]:
                u = x["xbrl"]
                if u not in cache or len(cache[u]) < 3:
                    rr = s.get(u, timeout=60)
                    rr.raise_for_status()
                    cache[u] = filing_values(rr.text)
                try:
                    prom = float(x.get("pr_and_prgrp"))
                except (TypeError, ValueError):
                    prom = None
                vals.append(cache[u] + [prom])
            (f1, d1, pl1, p1), (f0, d0, _, p0) = vals
            lab = lambda d: d.strftime("%b %Y")
            return sym, {"fii": f1, "dii": d1, "pledge": pl1, "prom": p1, "fii_prev": f0, "dii_prev": d0, "prom_prev": p0,
                         "q": lab(q[0][0]), "q_prev": lab(q[1][0])}
        except Exception:
            return sym, None

    with ThreadPoolExecutor(workers) as ex:
        for sym, v in ex.map(one, symbols):
            if v:
                out[sym] = v
    return out
