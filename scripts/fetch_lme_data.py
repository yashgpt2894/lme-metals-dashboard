#!/usr/bin/env python3
"""
Fetch real, verified London Metal Exchange (LME) Non-Ferrous & Ferrous prices.
Sources:
  1. Westmetall (https://www.westmetall.com/en/markdaten.php) - Official LME Cash, 3-Month, Warehouse Stocks & daily history for Copper, Aluminium, Zinc, Nickel, Lead, Tin.
  2. Metalmetre (https://metalmetre.com/) - Official LME Cash & 3-Month Settlement for Aluminium Alloy, NASAAC, Cobalt, plus FX rates.
  3. TradingView LME Futures (https://www.tradingview.com/symbols/LME-*/contracts/) - Live LME cash-settled futures & forward curves for Lithium Hydroxide and Ferrous (Steel Scrap CFR Turkey/India/Taiwan, Steel Rebar FOB Turkey, Steel HRC FOB China/NW Europe/N.America).

Zero fabricated prices or synthetic history. Standard library only.
"""

import json
import os
import re
import sys
import urllib.request
from datetime import datetime, timezone, timedelta

UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"

MONTHS = {
    "january": 1, "february": 2, "march": 3, "april": 4,
    "may": 5, "june": 6, "july": 7, "august": 8,
    "september": 9, "october": 10, "november": 11, "december": 12,
}


def fetch_url(url: str, timeout: int = 20) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def parse_num(s: str):
    if not s:
        return None
    s = s.strip().replace("\u2212", "-").replace(",", "").replace("%", "").replace("+", "")
    if s in ("-", "—", "n/a", "N/A", ""):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def parse_westmetall_date(s: str):
    # e.g. "18. December 2026"
    m = re.match(r"^\s*(\d{1,2})\.\s+([A-Za-z]+)\s+(\d{4})\s*$", s)
    if not m:
        return None
    day = int(m.group(1))
    month = MONTHS.get(m.group(2).lower())
    year = int(m.group(3))
    if not month:
        return None
    return f"{year:04d}-{month:02d}-{day:02d}"


def market_structure(cash, three_m):
    if cash is None or three_m is None:
        return None, None
    spread = round(three_m - cash, 2)
    if spread > 0.005:
        return spread, "Contango"
    elif spread < -0.005:
        return spread, "Backwardation"
    return 0.0, "Flat"


def fetch_westmetall_metal(meta: dict) -> dict:
    url = f"https://www.westmetall.com/en/markdaten.php?action=table&field={meta['field']}"
    html = fetch_url(url)
    rows = re.findall(r"<tr[^>]*>([\s\S]*?)</tr>", html, flags=re.I)
    history = []
    for row in rows:
        cells = [re.sub(r"<[^>]+>", " ", c).strip() for c in re.findall(r"<t[dh][^>]*>([\s\S]*?)</t[dh]>", row, flags=re.I)]
        cells = [re.sub(r"\s+", " ", c) for c in cells]
        if len(cells) < 4:
            continue
        iso_date = parse_westmetall_date(cells[0])
        if not iso_date:
            continue
        cash = parse_num(cells[1])
        three_m = parse_num(cells[2])
        stock = parse_num(cells[3])
        if cash is None and three_m is None:
            continue
        history.append({
            "date": iso_date,
            "cash": cash,
            "threeMonth": three_m,
            "stock": int(stock) if stock is not None else None,
        })

    # Deduplicate by date, sort ascending, keep last 120 trading days (~6 months)
    by_date = {}
    for pt in history:
        by_date[pt["date"]] = pt
    sorted_hist = sorted(by_date.values(), key=lambda x: x["date"])[-120:]

    if not sorted_hist:
        raise RuntimeError(f"No rows parsed from Westmetall for {meta['name']}")

    latest = sorted_hist[-1]
    prev = sorted_hist[-2] if len(sorted_hist) >= 2 else None

    cash = latest["cash"]
    three_m = latest["threeMonth"]
    stock = latest["stock"]

    cash_chg = round(cash - prev["cash"], 2) if (prev and cash is not None and prev["cash"] is not None) else None
    cash_chg_pct = round((cash_chg / prev["cash"]) * 100, 2) if (cash_chg is not None and prev["cash"]) else None

    tm_chg = round(three_m - prev["threeMonth"], 2) if (prev and three_m is not None and prev["threeMonth"] is not None) else None
    tm_chg_pct = round((tm_chg / prev["threeMonth"]) * 100, 2) if (tm_chg is not None and prev["threeMonth"]) else None

    stock_chg = (stock - prev["stock"]) if (prev and stock is not None and prev["stock"] is not None) else None

    # 30-day (approx 21 trading days) & 90-day (approx 63 trading days) changes on Cash
    def pct_over(n_back):
        if len(sorted_hist) <= n_back or cash is None:
            return None
        base = sorted_hist[-(n_back + 1)]["cash"]
        if not base:
            return None
        return round(((cash - base) / base) * 100, 2)

    spread, structure = market_structure(cash, three_m)

    return {
        "id": meta["id"],
        "symbol": meta["symbol"],
        "lmeCode": meta["lmeCode"],
        "name": meta["name"],
        "group": "non-ferrous",
        "subgroup": meta["subgroup"],
        "unit": "USD/t",
        "unitShort": "$/t",
        "convertibleWeight": True,
        "tradeDate": latest["date"],
        "priceType": "Official LME Cash & 3-Month Settlement",
        "cash": cash,
        "threeMonth": three_m,
        "change": cash_chg,
        "changePct": cash_chg_pct,
        "threeMonthChange": tm_chg,
        "threeMonthChangePct": tm_chg_pct,
        "change30dPct": pct_over(21),
        "change90dPct": pct_over(63),
        "spread": spread,
        "structure": structure,
        "stock": stock,
        "stockChange": stock_chg,
        "historyAvailable": True,
        "history": sorted_hist,
        "forwardCurve": None,
        "sourceName": "Westmetall (LME Official)",
        "sourceUrl": url,
    }


def fetch_metalmetre() -> tuple:
    url = "https://metalmetre.com/"
    html = fetch_url(url)
    text = re.sub(r"<script[\s\S]*?<\/script>", " ", html, flags=re.I)
    text = re.sub(r"<style[\s\S]*?</style>", " ", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "\n", text)
    lines = [re.sub(r"\s+", " ", l).strip() for l in text.split("\n") if l.strip()]

    # Find trade date "As of YYYY-MM-DD"
    trade_date = None
    for l in lines:
        m = re.search(r"As of (\d{4}-\d{2}-\d{2})", l)
        if m:
            trade_date = m.group(1)
            break

    # Extract table rows from HTML directly
    rows = re.findall(r"<tr[^>]*>([\s\S]*?)</tr>", html, flags=re.I)
    settlements = {}
    fx = {}
    for row in rows:
        cells = [re.sub(r"<[^>]+>", " ", c).strip() for c in re.findall(r"<t[dh][^>]*>([\s\S]*?)</t[dh]>", row, flags=re.I)]
        cells = [re.sub(r"\s+", " ", c) for c in cells]
        if len(cells) >= 3:
            key = cells[0].lower()
            if key in ("aalloy", "aluminium", "copper", "cobalt", "nasaac", "nickel", "lead", "tin", "zinc"):
                # cells[1] like "2,820.00 0.00%" (Settlement 3M), cells[2] like "2,820.00 0.00%" (Settlement Cash)
                m3 = re.match(r"^([\d,\.]+)\s+([+\-\u2212]?[\d\.]+%)", cells[1])
                mc = re.match(r"^([\d,\.]+)\s+([+\-\u2212]?[\d\.]+%)", cells[2])
                if m3 and mc:
                    settlements[key] = {
                        "threeMonth": parse_num(m3.group(1)),
                        "threeMonthChangePct": parse_num(m3.group(2)),
                        "cash": parse_num(mc.group(1)),
                        "changePct": parse_num(mc.group(2)),
                    }
        if len(cells) >= 5 and cells[0] in ("EURUSD", "GBPUSD", "USDJPY", "USDCNY"):
            fx[cells[0]] = {
                "bid": parse_num(cells[1]),
                "ask": parse_num(cells[2]),
                "last": parse_num(cells[3]),
                "changePct": parse_num(cells[4]),
            }

    return trade_date, settlements, fx, url


def fetch_tradingview_lme_futures(meta: dict) -> dict:
    url = f"https://www.tradingview.com/symbols/{meta['tvSymbol']}/contracts/"
    html = fetch_url(url)
    rows = re.findall(r"<tr[^>]*>([\s\S]*?)</tr>", html, flags=re.I)
    contracts = []
    for row in rows:
        cells = [re.sub(r"<[^>]+>", " ", c).strip() for c in re.findall(r"<t[dh][^>]*>([\s\S]*?)</t[dh]>", row, flags=re.I)]
        cells = [re.sub(r"\s+", " ", c) for c in cells]
        # Expected: Symbol, Expiration, Price, Chg %, Chg, High, Low, Tech rating
        if len(cells) < 7:
            continue
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", cells[1]):
            continue
        code = cells[0].split()[0]
        # Extract month label like "(Dec 2026)"
        ml = re.search(r"\(([A-Za-z]{3}\s+\d{4})\)", cells[0])
        label = ml.group(1) if ml else cells[1][:7]
        price = parse_num(cells[2])
        chg_pct = parse_num(cells[3])
        chg = parse_num(cells[4])
        high = parse_num(cells[5])
        low = parse_num(cells[6])
        if price is None:
            continue
        contracts.append({
            "code": code,
            "label": label,
            "expiration": cells[1],
            "price": price,
            "change": chg,
            "changePct": chg_pct,
            "high": high,
            "low": low,
        })

    if not contracts:
        raise RuntimeError(f"No contracts parsed from TradingView for {meta['name']}")

    front = contracts[0]
    three_m_contract = contracts[3] if len(contracts) >= 4 else (contracts[-1] if len(contracts) > 1 else None)
    front_price = front["price"]
    tm_price = three_m_contract["price"] if three_m_contract else None
    spread, structure = market_structure(front_price, tm_price)

    today_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    return {
        "id": meta["id"],
        "symbol": meta["symbol"],
        "lmeCode": meta["lmeCode"],
        "name": meta["name"],
        "group": meta["group"],
        "subgroup": meta["subgroup"],
        "unit": meta["unit"],
        "unitShort": meta["unitShort"],
        "convertibleWeight": meta["unit"] == "USD/t",
        "tradeDate": today_utc,
        "priceType": f"LME Cash-Settled Futures ({front['label']} Front / {three_m_contract['label'] if three_m_contract else '3M'} Forward)",
        "cash": front_price,
        "threeMonth": tm_price,
        "change": front["change"],
        "changePct": front["changePct"],
        "threeMonthChange": three_m_contract["change"] if three_m_contract else None,
        "threeMonthChangePct": three_m_contract["changePct"] if three_m_contract else None,
        "change30dPct": None,
        "change90dPct": None,
        "spread": spread,
        "structure": structure,
        "stock": None,
        "stockChange": None,
        "historyAvailable": False,
        "historyNote": "Daily spot history is not published in free public feeds for this cash-settled contract; live LME forward curve shown instead.",
        "history": [],
        "forwardCurve": contracts[:12],
        "sourceName": "TradingView (LME Futures)",
        "sourceUrl": url,
    }


def fetch_usd_inr() -> dict:
    """Real USD->INR rate from Frankfurter (ECB reference rates); fallback open.er-api.com. Never hardcoded."""
    try:
        d = json.loads(fetch_url("https://api.frankfurter.dev/v1/latest?from=USD&to=INR"))
        rate = float(d["rates"]["INR"])
        return {"usd_inr": rate, "date": d.get("date"), "source": "Frankfurter (ECB reference rates)", "sourceUrl": "https://api.frankfurter.dev/v1/latest?from=USD&to=INR"}
    except Exception as e:
        print(f"Frankfurter USD/INR failed ({e}); trying open.er-api.com", file=sys.stderr)
    d = json.loads(fetch_url("https://open.er-api.com/v6/latest/USD"))
    rate = float(d["rates"]["INR"])
    date = datetime.fromtimestamp(d["time_last_update_unix"], tz=timezone.utc).strftime("%Y-%m-%d")
    return {"usd_inr": rate, "date": date, "source": "ExchangeRate-API (open.er-api.com)", "sourceUrl": "https://open.er-api.com/v6/latest/USD"}


def main():
    westmetall_specs = [
        {"id": "copper", "symbol": "Cu", "lmeCode": "CA", "name": "Copper", "subgroup": "Base Metal", "field": "LME_Cu_cash"},
        {"id": "aluminium", "symbol": "Al", "lmeCode": "AH", "name": "Aluminium", "subgroup": "Base Metal", "field": "LME_Al_cash"},
        {"id": "zinc", "symbol": "Zn", "lmeCode": "ZS", "name": "Zinc", "subgroup": "Base Metal", "field": "LME_Zn_cash"},
        {"id": "nickel", "symbol": "Ni", "lmeCode": "NI", "name": "Nickel", "subgroup": "Base Metal", "field": "LME_Ni_cash"},
        {"id": "lead", "symbol": "Pb", "lmeCode": "PB", "name": "Lead", "subgroup": "Base Metal", "field": "LME_Pb_cash"},
        {"id": "tin", "symbol": "Sn", "lmeCode": "SN", "name": "Tin", "subgroup": "Base Metal", "field": "LME_Sn_cash"},
    ]

    metals = []

    # 1. Westmetall 6 core Non-Ferrous metals
    for spec in westmetall_specs:
        print(f"Fetching Westmetall {spec['name']}...", file=sys.stderr)
        metals.append(fetch_westmetall_metal(spec))

    # 2. Metalmetre for Aluminium Alloy, NASAAC, Cobalt + FX
    print("Fetching Metalmetre (Alloy, NASAAC, Cobalt, FX)...", file=sys.stderr)
    mm_date, mm_settlements, fx, mm_url = fetch_metalmetre()

    mm_specs = [
        {"key": "aalloy", "id": "aluminium-alloy", "symbol": "AA", "lmeCode": "AA", "name": "Aluminium Alloy", "subgroup": "Secondary Alloy"},
        {"key": "nasaac", "id": "nasaac", "symbol": "NA", "lmeCode": "NA", "name": "NASAAC", "subgroup": "Secondary Alloy"},
        {"key": "cobalt", "id": "cobalt", "symbol": "Co", "lmeCode": "CO", "name": "Cobalt", "subgroup": "EV / Battery"},
    ]
    for spec in mm_specs:
        s = mm_settlements.get(spec["key"])
        if not s:
            print(f"WARNING: Metalmetre missing {spec['name']}", file=sys.stderr)
            continue
        spread, structure = market_structure(s["cash"], s["threeMonth"])
        metals.append({
            "id": spec["id"],
            "symbol": spec["symbol"],
            "lmeCode": spec["lmeCode"],
            "name": spec["name"],
            "group": "non-ferrous",
            "subgroup": spec["subgroup"],
            "unit": "USD/t",
            "unitShort": "$/t",
            "convertibleWeight": True,
            "tradeDate": mm_date or datetime.now(timezone.utc).strftime("%Y-%m-%d"),
            "priceType": "Official LME Cash & 3-Month Settlement",
            "cash": s["cash"],
            "threeMonth": s["threeMonth"],
            "change": None,
            "changePct": s["changePct"],
            "threeMonthChange": None,
            "threeMonthChangePct": s["threeMonthChangePct"],
            "change30dPct": None,
            "change90dPct": None,
            "spread": spread,
            "structure": structure,
            "stock": None,
            "stockChange": None,
            "historyAvailable": False,
            "historyNote": "Latest official LME Cash & 3M settlement verified; multi-month public daily series unavailable for this contract.",
            "history": [],
            "forwardCurve": None,
            "sourceName": "Metalmetre (LME Official)",
            "sourceUrl": mm_url,
        })

    # 3. TradingView LME Cash-Settled Futures: Lithium Hydroxide + 7 Ferrous contracts
    tv_specs = [
        {"id": "lithium-hydroxide", "symbol": "LiOH", "lmeCode": "LTH", "name": "Lithium Hydroxide CIF", "group": "non-ferrous", "subgroup": "EV / Battery", "tvSymbol": "LME-LH1!", "unit": "USD/t", "unitShort": "$/t"},
        {"id": "steel-scrap-turkey", "symbol": "SC", "lmeCode": "SC", "name": "Steel Scrap CFR Turkey", "group": "ferrous", "subgroup": "Platts Scrap", "tvSymbol": "LME-SC1!", "unit": "USD/t", "unitShort": "$/t"},
        {"id": "steel-rebar-turkey", "symbol": "SR", "lmeCode": "SR", "name": "Steel Rebar FOB Turkey", "group": "ferrous", "subgroup": "Platts Rebar", "tvSymbol": "LME-SR1!", "unit": "USD/t", "unitShort": "$/t"},
        {"id": "steel-hrc-china", "symbol": "HC", "lmeCode": "HC", "name": "Steel HRC FOB China", "group": "ferrous", "subgroup": "Argus HRC", "tvSymbol": "LME-HC1!", "unit": "USD/t", "unitShort": "$/t"},
        {"id": "steel-hrc-nwe", "symbol": "HN", "lmeCode": "HN", "name": "Steel HRC NW Europe", "group": "ferrous", "subgroup": "Argus HRC", "tvSymbol": "LME-HN1!", "unit": "USD/t", "unitShort": "$/t"},
        {"id": "steel-scrap-india", "symbol": "SI", "lmeCode": "SI", "name": "Steel Scrap CFR India", "group": "ferrous", "subgroup": "Platts Scrap", "tvSymbol": "LME-SI1!", "unit": "USD/t", "unitShort": "$/t"},
        {"id": "steel-scrap-taiwan", "symbol": "ST", "lmeCode": "ST", "name": "Steel Scrap CFR Taiwan", "group": "ferrous", "subgroup": "Argus Scrap", "tvSymbol": "LME-ST1!", "unit": "USD/t", "unitShort": "$/t"},
        {"id": "steel-hrc-us", "symbol": "HU", "lmeCode": "HU", "name": "Steel HRC N. America", "group": "ferrous", "subgroup": "Platts HRC", "tvSymbol": "LME-HU1!", "unit": "USD/st", "unitShort": "$/st"},
    ]

    for spec in tv_specs:
        print(f"Fetching TradingView LME {spec['name']} ({spec['tvSymbol']})...", file=sys.stderr)
        metals.append(fetch_tradingview_lme_futures(spec))

    now_utc = datetime.now(timezone.utc)
    now_ist = now_utc.astimezone(timezone(timedelta(hours=5, minutes=30)))

    non_ferrous = [m for m in metals if m["group"] == "non-ferrous"]
    ferrous = [m for m in metals if m["group"] == "ferrous"]

    payload = {
        "schemaVersion": "1.0",
        "fetchedAtUtc": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "fetchedAtIst": now_ist.strftime("%Y-%m-%d %H:%M IST"),
        "latestOfficialTradeDate": max((m["tradeDate"] for m in non_ferrous if m["historyAvailable"]), default=now_utc.strftime("%Y-%m-%d")),
        "counts": {
            "total": len(metals),
            "nonFerrous": len(non_ferrous),
            "ferrous": len(ferrous),
            "withDailyHistory": sum(1 for m in metals if m["historyAvailable"]),
            "withForwardCurve": sum(1 for m in metals if m["forwardCurve"]),
        },
        "fx": {**fx, **fetch_usd_inr()},
        "sources": [
            {
                "name": "Westmetall (LME Official Settlements & Warehouse Stocks)",
                "url": "https://www.westmetall.com/en/markdaten.php",
                "covers": "Copper, Aluminium, Zinc, Nickel, Lead, Tin (Cash, 3M, Warehouse Stock & 120-day daily history)",
            },
            {
                "name": "Metalmetre (LME Official Settlements & FX)",
                "url": "https://metalmetre.com/",
                "covers": "Aluminium Alloy, NASAAC, Cobalt (Official Cash & 3M Settlement) and G4 FX",
            },
            {
                "name": "TradingView LME Futures",
                "url": "https://www.tradingview.com/markets/futures/quotes-metals/",
                "covers": "LME Lithium Hydroxide CIF and all 7 LME Ferrous cash-settled futures & forward curves",
            },
        ],
        "metals": metals,
    }

    out_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "lme-prices.json")
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)

    print(f"Wrote {len(metals)} verified LME contracts to {out_path}")
    for m in metals:
        hist_info = f"{len(m['history'])}d hist" if m["historyAvailable"] else f"{len(m['forwardCurve'] or [])}m curve"
        print(f"  [{m['group']:11s}] {m['name']:24s} Cash/Front={m['cash']}  3M={m['threeMonth']}  {m['unit']}  ({m['tradeDate']}, {hist_info})")


if __name__ == "__main__":
    main()
