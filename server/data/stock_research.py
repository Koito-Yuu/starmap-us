"""Institutional & Academic Equity Research Framework.

Computes transparent, auditable equity research models directly from SEC EDGAR
XBRL filings, market quotes, daily price histories, SPY benchmark, and 10Y
Treasury risk-free rates — with zero opaque black-box scoring:

1. Enterprise Valuation & Multiples (EV/EBITDA, EV/EBIT, EV/Sales, P/FCF,
   FCF Yield, FCF ex-SBC Yield, Shareholder Yield, E/P vs 10Y Treasury)
2. Quality & Forensic Accounting:
   - Piotroski F-Score (0–9, Piotroski 2000, Journal of Accounting Research)
   - Altman Z-Score (Altman 1968, financial sector transparently excluded)
   - Beneish M-Score (Beneish 1999, FAJ, 8-factor forensic accrual model)
3. 5-Factor DuPont ROE Decomposition (Tax × Interest × Op Margin × Turnover × Leverage)
4. ROIC vs WACC Economic Profit (EVA) & Two-Stage Reverse DCF + 5×5 Sensitivity Matrix
   (Mauboussin Expectations Investing / Damodaran / McKinsey Valuation)
5. CAPM Risk, Factor Exposure & Relative Strength vs SPY
   (Alpha, Beta, R², Idiosyncratic Vol, Sharpe, Sortino, Calmar, 12-1M Momentum)
6. 5-Pillar Executive Research Cockpit with explicit falsification triggers.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np

DEFAULT_RF_PCT = 4.25
DEFAULT_ERP_PCT = 5.0
DEFAULT_TERMINAL_G_PCT = 2.5
DEFAULT_TAX_RATE = 0.21
FINANCIAL_HINTS = ("银行", "保险", "金融", "证券", "券商", "资本市场", "多元金融", "bank", "insurance", "financial")


def _num(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def _r(value: float | None, digits: int = 2) -> float | None:
    if value is None:
        return None
    val = float(value)
    return round(val, digits) if math.isfinite(val) else None


def _div(num: float | None, den: float | None, *, allow_neg_den: bool = False) -> float | None:
    if num is None or den is None or den == 0:
        return None
    if not allow_neg_den and den < 0:
        return None
    return num / den


def _pct(num: float | None, den: float | None, *, allow_neg_den: bool = False) -> float | None:
    val = _div(num, den, allow_neg_den=allow_neg_den)
    return val * 100.0 if val is not None else None


def _is_financial(industry: str, sec_flag: bool = False) -> bool:
    if sec_flag:
        return True
    lowered = (industry or "").lower()
    return any(hint in lowered for hint in FINANCIAL_HINTS)


def piotroski_f_score(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Piotroski (2000) 9-point accounting strength score with itemized evidence."""
    if not rows:
        return {"available": False, "score": None, "max_score": 0, "criteria": []}
    cur = rows[-1]
    prev = rows[-2] if len(rows) >= 2 else {}

    def _roa(row: dict[str, Any]) -> float | None:
        return _div(_num(row.get("net_income")), _num(row.get("total_assets")))

    def _cfo_ta(row: dict[str, Any]) -> float | None:
        return _div(_num(row.get("ocf")), _num(row.get("total_assets")))

    def _lt_lev(row: dict[str, Any]) -> float | None:
        ltd = _num(row.get("long_term_debt"))
        if ltd is None:
            ltd = _num(row.get("total_debt"))
        return _div(ltd, _num(row.get("total_assets")))

    def _curr_ratio(row: dict[str, Any]) -> float | None:
        return _div(_num(row.get("current_assets")), _num(row.get("current_liabilities")))

    def _gm(row: dict[str, Any]) -> float | None:
        return _div(_num(row.get("gross_profit")), _num(row.get("revenue")))

    def _at(row: dict[str, Any]) -> float | None:
        return _div(_num(row.get("revenue")), _num(row.get("total_assets")))

    roa_c, roa_p = _roa(cur), _roa(prev)
    cfo_c = _cfo_ta(cur)
    ni_c, ocf_c = _num(cur.get("net_income")), _num(cur.get("ocf"))
    lev_c, lev_p = _lt_lev(cur), _lt_lev(prev)
    cr_c, cr_p = _curr_ratio(cur), _curr_ratio(prev)
    sh_c = _num(cur.get("shares_diluted")) or _num(cur.get("shares_outstanding"))
    sh_p = _num(prev.get("shares_diluted")) or _num(prev.get("shares_outstanding"))
    gm_c, gm_p = _gm(cur), _gm(prev)
    at_c, at_p = _at(cur), _at(prev)

    def _fmt_pct(v: float | None) -> str:
        return f"{v * 100:.1f}%" if v is not None else "—"

    def _fmt_num(v: float | None, d: int = 2) -> str:
        return f"{v:.{d}f}" if v is not None else "—"

    criteria = [
        {
            "id": "roa_pos",
            "group": "盈利能力",
            "label": "ROA 为正（盈利）",
            "passed": (roa_c > 0) if roa_c is not None else None,
            "current": _fmt_pct(roa_c),
            "prior": _fmt_pct(roa_p),
        },
        {
            "id": "ocf_pos",
            "group": "盈利能力",
            "label": "经营现金流（OCF）为正",
            "passed": (ocf_c > 0) if ocf_c is not None else None,
            "current": _fmt_pct(cfo_c),
            "prior": "OCF / 总资产",
        },
        {
            "id": "roa_up",
            "group": "盈利能力",
            "label": "ROA 同比改善",
            "passed": (roa_c > roa_p) if (roa_c is not None and roa_p is not None) else None,
            "current": _fmt_pct(roa_c),
            "prior": _fmt_pct(roa_p),
        },
        {
            "id": "accrual",
            "group": "盈利能力",
            "label": "现金流质量（OCF > 净利润）",
            "passed": (ocf_c > ni_c) if (ocf_c is not None and ni_c is not None) else None,
            "current": _fmt_pct(cfo_c),
            "prior": _fmt_pct(roa_c),
        },
        {
            "id": "lev_down",
            "group": "杠杆与流动性",
            "label": "长期杠杆率下降或持平",
            "passed": (lev_c <= lev_p + 1e-4) if (lev_c is not None and lev_p is not None) else None,
            "current": _fmt_pct(lev_c),
            "prior": _fmt_pct(lev_p),
        },
        {
            "id": "liq_up",
            "group": "杠杆与流动性",
            "label": "流动比率同比提升",
            "passed": (cr_c > cr_p) if (cr_c is not None and cr_p is not None) else None,
            "current": _fmt_num(cr_c),
            "prior": _fmt_num(cr_p),
        },
        {
            "id": "no_dilution",
            "group": "杠杆与流动性",
            "label": "未净增发稀释股本（≤ +1%）",
            "passed": (sh_c <= sh_p * 1.01) if (sh_c is not None and sh_p is not None and sh_p > 0) else None,
            "current": f"{((sh_c / sh_p - 1) * 100):+.1f}%" if (sh_c is not None and sh_p is not None and sh_p > 0) else "—",
            "prior": "股本同比变动",
        },
        {
            "id": "gm_up",
            "group": "运营效率",
            "label": "毛利率同比扩张",
            "passed": (gm_c > gm_p) if (gm_c is not None and gm_p is not None) else None,
            "current": _fmt_pct(gm_c),
            "prior": _fmt_pct(gm_p),
        },
        {
            "id": "turnover_up",
            "group": "运营效率",
            "label": "总资产周转率提升",
            "passed": (at_c > at_p) if (at_c is not None and at_p is not None) else None,
            "current": _fmt_num(at_c),
            "prior": _fmt_num(at_p),
        },
    ]
    evaluated = [item for item in criteria if item["passed"] is not None]
    passed = sum(1 for item in evaluated if item["passed"])
    max_score = len(evaluated)
    if max_score < 5:
        regime, tone = "样本不足", "neutral"
    elif passed >= 7:
        regime, tone = "财务质量强健（7–9 分）", "ok"
    elif passed >= 4:
        regime, tone = "财务质量中性（4–6 分）", "warning"
    else:
        regime, tone = "基本面偏弱（0–3 分）", "danger"
    return {
        "available": max_score >= 5,
        "score": passed if max_score >= 5 else None,
        "max_score": max_score,
        "date": cur.get("date"),
        "prior_date": prev.get("date"),
        "regime": regime,
        "tone": tone,
        "criteria": criteria,
    }


def altman_z_score(
    row: dict[str, Any] | None,
    market_cap: float | None,
    *,
    is_financial: bool = False,
) -> dict[str, Any]:
    """Altman (1968) original 5-factor Z-Score for non-financial public firms."""
    if is_financial:
        return {
            "available": False,
            "applicable": False,
            "score": None,
            "zone": "金融企业不适用",
            "tone": "neutral",
            "note": "银行、保险与多元金融机构的资产负债结构特殊，Altman Z-Score 不适用。",
            "components": [],
        }
    if not row:
        return {"available": False, "applicable": True, "score": None, "zone": "样本不足", "tone": "neutral", "components": []}
    ta = _num(row.get("total_assets"))
    tl = _num(row.get("total_liabilities"))
    ca = _num(row.get("current_assets"))
    cl = _num(row.get("current_liabilities"))
    re_val = _num(row.get("retained_earnings"))
    ebit = _num(row.get("operating_income"))
    rev = _num(row.get("revenue"))
    mve = _num(market_cap)
    if not ta or ta <= 0 or not tl or tl <= 0 or None in (ca, cl, re_val, ebit, rev, mve):
        return {
            "available": False,
            "applicable": True,
            "score": None,
            "zone": "字段不全",
            "tone": "neutral",
            "note": "缺少营运资本、留存收益、EBIT 或市值，暂无法计算标准 Altman Z-Score。",
            "components": [],
        }
    x1 = (ca - cl) / ta
    x2 = re_val / ta
    x3 = ebit / ta
    x4 = mve / tl
    x5 = rev / ta
    z = 1.2 * x1 + 1.4 * x2 + 3.3 * x3 + 0.6 * x4 + 1.0 * x5
    if z > 2.99:
        zone, tone = "安全区（Z > 2.99）", "ok"
    elif z >= 1.81:
        zone, tone = "灰色观察区（1.81–2.99）", "warning"
    else:
        zone, tone = "偿债警戒区（Z < 1.81）", "danger"
    return {
        "available": True,
        "applicable": True,
        "score": _r(z, 2),
        "date": row.get("date"),
        "zone": zone,
        "tone": tone,
        "components": [
            {"code": "X1", "label": "营运资本 / 总资产", "weight": 1.2, "raw": _r(x1, 3), "contrib": _r(1.2 * x1, 2)},
            {"code": "X2", "label": "留存收益 / 总资产", "weight": 1.4, "raw": _r(x2, 3), "contrib": _r(1.4 * x2, 2)},
            {"code": "X3", "label": "EBIT / 总资产", "weight": 3.3, "raw": _r(x3, 3), "contrib": _r(3.3 * x3, 2)},
            {"code": "X4", "label": "总市值 / 总负债", "weight": 0.6, "raw": _r(x4, 2), "contrib": _r(0.6 * x4, 2)},
            {"code": "X5", "label": "营业收入 / 总资产", "weight": 1.0, "raw": _r(x5, 3), "contrib": _r(1.0 * x5, 2)},
        ],
    }


def beneish_m_score(rows: list[dict[str, Any]], *, is_financial: bool = False) -> dict[str, Any]:
    """Beneish (1999) 8-factor forensic earnings-quality model (M > -1.78 red flag)."""
    if is_financial:
        return {
            "available": False,
            "applicable": False,
            "score": None,
            "flag": "金融企业不适用",
            "tone": "neutral",
            "note": "金融企业缺少标准应收/存货/固定资产结构，Beneish M-Score 不适用。",
            "indices": [],
        }
    if len(rows) < 2:
        return {"available": False, "applicable": True, "score": None, "flag": "需至少两年年报", "tone": "neutral", "indices": []}
    c, p = rows[-1], rows[-2]
    rev_c, rev_p = _num(c.get("revenue")), _num(p.get("revenue"))
    ta_c, ta_p = _num(c.get("total_assets")), _num(p.get("total_assets"))
    gp_c, gp_p = _num(c.get("gross_profit")), _num(p.get("gross_profit"))
    ni_c, ocf_c = _num(c.get("net_income")), _num(c.get("ocf"))
    if not rev_c or not rev_p or not ta_c or not ta_p or rev_c <= 0 or rev_p <= 0 or ta_c <= 0 or ta_p <= 0:
        return {"available": False, "applicable": True, "score": None, "flag": "基础财报字段不足", "tone": "neutral", "indices": []}

    def _safe_idx(cur_ratio: float | None, prev_ratio: float | None) -> tuple[float, bool]:
        if cur_ratio is not None and prev_ratio is not None and prev_ratio > 0:
            val = cur_ratio / prev_ratio
            if math.isfinite(val) and 0 <= val <= 10:
                return val, True
        return 1.0, False

    dsri, ok_dsri = _safe_idx(_div(_num(c.get("receivables")), rev_c), _div(_num(p.get("receivables")), rev_p))
    gmi, ok_gmi = _safe_idx(_div(gp_p, rev_p), _div(gp_c, rev_c))

    def _non_hard_ratio(row: dict[str, Any], ta: float) -> float | None:
        ca, ppe = _num(row.get("current_assets")), _num(row.get("ppe"))
        if ca is None or ppe is None:
            return None
        return max(0.0, 1.0 - (ca + ppe) / ta)

    aqi, ok_aqi = _safe_idx(_non_hard_ratio(c, ta_c), _non_hard_ratio(p, ta_p))
    sgi = rev_c / rev_p
    ok_sgi = True

    def _dep_rate(row: dict[str, Any]) -> float | None:
        dep, ppe = _num(row.get("depreciation")), _num(row.get("ppe"))
        if dep is None or ppe is None or (abs(dep) + ppe) <= 0:
            return None
        return abs(dep) / (abs(dep) + ppe)

    depi, ok_depi = _safe_idx(_dep_rate(p), _dep_rate(c))
    sgai, ok_sgai = _safe_idx(_div(_num(c.get("sga")), rev_c), _div(_num(p.get("sga")), rev_p))
    lvgi, ok_lvgi = _safe_idx(_div(_num(c.get("total_liabilities")), ta_c), _div(_num(p.get("total_liabilities")), ta_p))
    tata = _div((ni_c - ocf_c) if (ni_c is not None and ocf_c is not None) else None, ta_c)
    ok_tata = tata is not None
    tata_val = tata if tata is not None else 0.0

    observed = sum(1 for flag in (ok_dsri, ok_gmi, ok_aqi, ok_sgi, ok_depi, ok_sgai, ok_lvgi, ok_tata) if flag)
    if observed < 5:
        return {"available": False, "applicable": True, "score": None, "flag": "可用取证因子不足", "tone": "neutral", "indices": []}

    m = (
        -4.84
        + 0.920 * dsri
        + 0.528 * gmi
        + 0.404 * aqi
        + 0.892 * sgi
        + 0.115 * depi
        - 0.172 * sgai
        + 4.679 * tata_val
        - 0.327 * lvgi
    )
    if m <= -2.22:
        flag, tone = "盈余质量稳健（M ≤ −2.22）", "ok"
    elif m <= -1.78:
        flag, tone = "正常区间（−2.22 < M ≤ −1.78）", "ok"
    else:
        flag, tone = "需复核应计与增速异常（M > −1.78）", "warning"
    return {
        "available": True,
        "applicable": True,
        "score": _r(m, 2),
        "threshold": -1.78,
        "observed_factors": observed,
        "date": c.get("date"),
        "flag": flag,
        "tone": tone,
        "indices": [
            {"code": "DSRI", "label": "应收账款天数指数", "value": _r(dsri, 2), "observed": ok_dsri},
            {"code": "GMI", "label": "毛利率恶化指数", "value": _r(gmi, 2), "observed": ok_gmi},
            {"code": "AQI", "label": "非硬资产质量指数", "value": _r(aqi, 2), "observed": ok_aqi},
            {"code": "SGI", "label": "营收增长指数", "value": _r(sgi, 2), "observed": ok_sgi},
            {"code": "DEPI", "label": "折旧率变动指数", "value": _r(depi, 2), "observed": ok_depi},
            {"code": "SGAI", "label": "费用率变动指数", "value": _r(sgai, 2), "observed": ok_sgai},
            {"code": "LVGI", "label": "财务杠杆指数", "value": _r(lvgi, 2), "observed": ok_lvgi},
            {"code": "TATA", "label": "总应计 / 总资产", "value": _r(tata_val, 3), "observed": ok_tata},
        ],
    }


def dupont_five_factor(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """5-factor DuPont ROE = Tax Burden × Interest Burden × Op Margin × Asset Turnover × Leverage."""
    if not rows:
        return {"available": False, "rows": [], "driver": ""}
    series: list[dict[str, Any]] = []
    for idx, row in enumerate(rows[-5:]):
        prev = rows[-5:][idx - 1] if idx > 0 else None

        def _avg(key: str) -> float | None:
            cur_v = _num(row.get(key))
            prev_v = _num(prev.get(key)) if prev else None
            if cur_v is None:
                return None
            return (cur_v + prev_v) / 2.0 if prev_v is not None else cur_v

        rev = _num(row.get("revenue"))
        ebit = _num(row.get("operating_income"))
        ebt = _num(row.get("pretax_income"))
        ni = _num(row.get("net_income"))
        avg_assets = _avg("total_assets")
        avg_equity = _avg("equity")
        tax_burden = _div(ni, ebt, allow_neg_den=True) if ebt not in (None, 0) else None
        interest_burden = _div(ebt, ebit, allow_neg_den=True) if ebit not in (None, 0) else None
        op_margin = _div(ebit, rev)
        asset_turnover = _div(rev, avg_assets)
        equity_mult = _div(avg_assets, avg_equity)
        roe = _pct(ni, avg_equity)
        if roe is None and None not in (tax_burden, interest_burden, op_margin, asset_turnover, equity_mult):
            roe = tax_burden * interest_burden * op_margin * asset_turnover * equity_mult * 100.0
        series.append(
            {
                "date": row.get("date"),
                "year": str(row.get("date") or "")[:4],
                "roe": _r(roe, 2),
                "tax_burden": _r(tax_burden, 3),
                "interest_burden": _r(interest_burden, 3),
                "operating_margin": _r(op_margin * 100.0 if op_margin is not None else None, 2),
                "asset_turnover": _r(asset_turnover, 2),
                "equity_multiplier": _r(equity_mult, 2),
            }
        )
    valid = [r for r in series if r["roe"] is not None]
    driver = ""
    if len(valid) >= 2:
        a, b = valid[0], valid[-1]
        diffs = []
        if a["operating_margin"] and b["operating_margin"] and a["operating_margin"] > 0:
            diffs.append(("营业利润率", (b["operating_margin"] / a["operating_margin"] - 1) * 100))
        if a["asset_turnover"] and b["asset_turnover"] and a["asset_turnover"] > 0:
            diffs.append(("资产周转率", (b["asset_turnover"] / a["asset_turnover"] - 1) * 100))
        if a["equity_multiplier"] and b["equity_multiplier"] and a["equity_multiplier"] > 0:
            diffs.append(("财务杠杆倍数", (b["equity_multiplier"] / a["equity_multiplier"] - 1) * 100))
        if diffs:
            lead = max(diffs, key=lambda item: abs(item[1]))
            direction = "扩张" if lead[1] >= 0 else "收缩"
            driver = f"近 {len(valid)} 财年 ROE 主要驱动因子为{lead[0]}（{direction} {lead[1]:+.1f}%）"
    return {
        "available": bool(valid),
        "rows": series,
        "latest": valid[-1] if valid else None,
        "driver": driver,
    }


def enterprise_valuation(
    quote: dict[str, Any],
    sec_row: dict[str, Any] | None,
    score_metrics: dict[str, Any] | None,
    rf_pct: float = DEFAULT_RF_PCT,
) -> dict[str, Any]:
    """Enterprise Value multiples, cash flow yields, and shareholder yield."""
    mcap = _num(quote.get("market_cap"))
    row = sec_row or {}
    total_debt = _num(row.get("total_debt"))
    if total_debt is None:
        lt = _num(row.get("long_term_debt"))
        st = _num(row.get("short_term_debt"))
        if lt is not None or st is not None:
            total_debt = (lt or 0.0) + (st or 0.0)
    cash = _num(row.get("cash_and_st_inv"))
    if cash is None:
        cash = _num(row.get("cash"))
    leases = _num(row.get("operating_lease_liability"))
    total_debt_incl_leases = _num(row.get("total_debt_incl_leases"))
    net_debt = (total_debt - cash) if (total_debt is not None and cash is not None) else None
    net_debt_incl_leases = (
        (total_debt_incl_leases - cash)
        if (total_debt_incl_leases is not None and cash is not None)
        else None
    )
    ev = (mcap + net_debt) if (mcap is not None and net_debt is not None) else mcap
    ev_incl_leases = (
        (mcap + net_debt_incl_leases)
        if (mcap is not None and net_debt_incl_leases is not None)
        else None
    )
    rev = _num(row.get("revenue"))
    ebit = _num(row.get("operating_income"))
    ebitda = _num(row.get("ebitda"))
    fcf = _num(row.get("fcf"))
    fcf_ex_sbc = _num(row.get("fcf_ex_sbc"))
    sbc = abs(_num(row.get("sbc")) or 0.0) if row.get("sbc") is not None else None
    returned = abs(_num(row.get("dividends_paid")) or 0.0) + abs(_num(row.get("buybacks")) or 0.0)
    has_return = row.get("dividends_paid") is not None or row.get("buybacks") is not None

    pe = _num((score_metrics or {}).get("pe")) or _num(quote.get("pe"))
    pb = _num((score_metrics or {}).get("pb")) or _num(quote.get("pb"))
    earnings_yield = (100.0 / pe) if (pe is not None and pe > 0) else None
    ey_spread = (earnings_yield - rf_pct) if earnings_yield is not None else None

    return {
        "as_of": row.get("date"),
        "market_cap": _r(mcap, 0),
        "total_debt": _r(total_debt, 0),
        "cash": _r(cash, 0),
        "operating_lease_liability": _r(leases, 0),
        "net_debt": _r(net_debt, 0),
        "net_debt_incl_leases": _r(net_debt_incl_leases, 0),
        "ev": _r(ev, 0),
        "ev_incl_leases": _r(ev_incl_leases, 0),
        "ev_incl_leases_ebitda": _r(_div(ev_incl_leases, ebitda), 2) if (ev_incl_leases and ev_incl_leases > 0 and ebitda and ebitda > 0) else None,
        "pe": _r(pe, 2),
        "pb": _r(pb, 2),
        "sector_pe": _r(_num((score_metrics or {}).get("sector_pe")), 2),
        "sector_pb": _r(_num((score_metrics or {}).get("sector_pb")), 2),
        "pe_percentile": _r(_num((score_metrics or {}).get("pe_percentile")), 1),
        "pb_percentile": _r(_num((score_metrics or {}).get("pb_percentile")), 1),
        "ev_ebitda": _r(_div(ev, ebitda), 2) if (ev and ev > 0 and ebitda and ebitda > 0) else None,
        "ev_ebit": _r(_div(ev, ebit), 2) if (ev and ev > 0 and ebit and ebit > 0) else None,
        "ev_sales": _r(_div(ev, rev), 2) if (ev and ev > 0 and rev and rev > 0) else None,
        "p_fcf": _r(_div(mcap, fcf), 2) if (mcap and mcap > 0 and fcf and fcf > 0) else None,
        "fcf_yield": _r(_pct(fcf, mcap), 2),
        "fcf_ex_sbc_yield": _r(_pct(fcf_ex_sbc, mcap), 2),
        "sbc_to_revenue": _r(_pct(sbc, rev), 2),
        "shareholder_yield": _r(_pct(returned, mcap), 2) if (has_return and mcap and mcap > 0) else None,
        "earnings_yield": _r(earnings_yield, 2),
        "rf_10y": _r(rf_pct, 2),
        "ey_minus_rf": _r(ey_spread, 2),
        "net_debt_to_ebitda": _r(_div(net_debt, ebitda), 2) if (net_debt is not None and ebitda and ebitda > 0) else None,
    }


def factor_risk_profile(
    bars: list[dict[str, Any]],
    spy_bars: list[dict[str, Any]],
    rf_pct: float = DEFAULT_RF_PCT,
) -> dict[str, Any]:
    """CAPM Alpha/Beta, Idiosyncratic Vol, Sharpe/Sortino/Calmar, 12-1M Momentum & RS vs SPY."""
    s_map = {str(b["t"])[:10]: float(b["c"]) for b in (bars or []) if b.get("t") and _num(b.get("c")) and float(b["c"]) > 0}
    m_map = {str(b["t"])[:10]: float(b["c"]) for b in (spy_bars or []) if b.get("t") and _num(b.get("c")) and float(b["c"]) > 0}
    s_dates = sorted(s_map)
    if len(s_dates) < 30:
        return {"available": False, "rs_series": []}

    s_prices = np.array([s_map[d] for d in s_dates], dtype=float)
    # 1Y standalone risk metrics (up to 252 sessions)
    win = s_prices[-253:] if len(s_prices) >= 253 else s_prices
    rets = np.diff(win) / win[:-1]
    rf_d = (rf_pct / 100.0) / 252.0
    excess_rets = rets - rf_d
    ann_ret = (win[-1] / win[0]) ** (252.0 / max(len(rets), 1)) - 1.0
    ann_vol = float(np.std(rets, ddof=1) * math.sqrt(252.0)) if len(rets) > 2 else None
    neg_excess = np.minimum(excess_rets, 0.0)
    downside_dev = float(math.sqrt(np.mean(neg_excess ** 2)) * math.sqrt(252.0)) if len(rets) > 2 else None
    running_peak = np.maximum.accumulate(win)
    drawdowns = win / running_peak - 1.0
    max_dd = float(np.min(drawdowns) * 100.0)
    sharpe = (float(np.mean(excess_rets)) * 252.0 / ann_vol) if (ann_vol and ann_vol > 1e-8) else None
    sortino = (float(np.mean(excess_rets)) * 252.0 / downside_dev) if (downside_dev and downside_dev > 1e-8) else None
    calmar = (ann_ret * 100.0 / abs(max_dd)) if (max_dd < -0.5) else None
    mom_12_1 = ((s_prices[-22] / s_prices[-252] - 1.0) * 100.0) if len(s_prices) >= 252 else None

    # Common-date CAPM & Relative Strength vs SPY
    common = sorted(set(s_map) & set(m_map))[-253:]
    beta = alpha_ann = corr = r2 = idio_vol = None
    excess_20d = excess_60d = excess_1y = None
    rs_series: list[dict[str, Any]] = []
    if len(common) >= 30:
        sp = np.array([s_map[d] for d in common], dtype=float)
        mp = np.array([m_map[d] for d in common], dtype=float)
        rs_r = np.diff(sp) / sp[:-1]
        rm_r = np.diff(mp) / mp[:-1]
        var_m = float(np.var(rm_r, ddof=1))
        if var_m > 1e-12:
            cov_sm = float(np.cov(rs_r, rm_r, ddof=1)[0, 1])
            beta = cov_sm / var_m
            alpha_d = float(np.mean(rs_r - rf_d) - beta * np.mean(rm_r - rf_d))
            alpha_ann = alpha_d * 252.0 * 100.0
            std_s = float(np.std(rs_r, ddof=1))
            std_m = math.sqrt(var_m)
            if std_s > 1e-12 and std_m > 1e-12:
                corr = max(-1.0, min(1.0, cov_sm / (std_s * std_m)))
                r2 = corr * corr
            resid = (rs_r - rf_d) - (alpha_d + beta * (rm_r - rf_d))
            idio_vol = float(np.std(resid, ddof=1) * math.sqrt(252.0) * 100.0)

        def _ex(k: int) -> float | None:
            if len(common) <= k:
                return None
            return ((sp[-1] / sp[-1 - k] - 1.0) - (mp[-1] / mp[-1 - k] - 1.0)) * 100.0

        excess_20d = _ex(20)
        excess_60d = _ex(60)
        excess_1y = _ex(len(common) - 1)
        tail_n = min(len(common), 180)
        ratios = sp[-tail_n:] / mp[-tail_n:]
        base = ratios[0] if ratios[0] > 0 else 1.0
        rs_dates = common[-tail_n:]
        rs_series = [{"d": rs_dates[i], "v": round(float(ratios[i] / base * 100.0), 2)} for i in range(tail_n)]

    return {
        "available": True,
        "observations": len(common) if len(common) >= 30 else len(win),
        "as_of": s_dates[-1],
        "beta": _r(beta, 2),
        "alpha_ann": _r(alpha_ann, 2),
        "corr_spy": _r(corr, 2),
        "r2_spy": _r(r2, 2),
        "vol_ann": _r(ann_vol * 100.0 if ann_vol is not None else None, 1),
        "idio_vol_ann": _r(idio_vol, 1),
        "downside_vol_ann": _r(downside_dev * 100.0 if downside_dev is not None else None, 1),
        "sharpe": _r(sharpe, 2),
        "sortino": _r(sortino, 2),
        "calmar": _r(calmar, 2),
        "max_drawdown": _r(max_dd, 1),
        "ann_return": _r(ann_ret * 100.0, 1),
        "mom_12_1": _r(mom_12_1, 1),
        "excess_20d": _r(excess_20d, 1),
        "excess_60d": _r(excess_60d, 1),
        "excess_1y": _r(excess_1y, 1),
        "rs_series": rs_series,
    }


def _two_stage_dcf_ev(fcf0: float, g5: float, wacc: float, g_term: float) -> float | None:
    if fcf0 <= 0 or wacc <= g_term + 0.005:
        return None
    pv = 0.0
    fcf = fcf0
    for yr in range(1, 6):
        fcf *= 1.0 + g5
        pv += fcf / ((1.0 + wacc) ** yr)
    for step, yr in enumerate(range(6, 11), start=1):
        g_fade = g5 + (g_term - g5) * (step / 5.0)
        fcf *= 1.0 + g_fade
        pv += fcf / ((1.0 + wacc) ** yr)
    tv = fcf * (1.0 + g_term) / (wacc - g_term)
    pv += tv / ((1.0 + wacc) ** 10)
    return pv


def _solve_implied_growth(market_ev: float, fcf0: float, wacc: float, g_term: float) -> float | None:
    if market_ev <= 0 or fcf0 <= 0 or wacc <= g_term + 0.005:
        return None
    lo, hi = -0.30, 0.70
    ev_lo = _two_stage_dcf_ev(fcf0, lo, wacc, g_term)
    ev_hi = _two_stage_dcf_ev(fcf0, hi, wacc, g_term)
    if ev_lo is None or ev_hi is None:
        return None
    if market_ev <= ev_lo:
        return lo * 100.0
    if market_ev >= ev_hi:
        return hi * 100.0
    for _ in range(50):
        mid = (lo + hi) / 2.0
        val = _two_stage_dcf_ev(fcf0, mid, wacc, g_term)
        if val is None:
            return None
        if val < market_ev:
            lo = mid
        else:
            hi = mid
    return ((lo + hi) / 2.0) * 100.0


def roic_wacc_and_dcf(
    quote: dict[str, Any],
    sec_row: dict[str, Any] | None,
    sec_ratio: dict[str, Any] | None,
    sec_trend: dict[str, Any] | None,
    beta: float | None,
    *,
    rf_pct: float = DEFAULT_RF_PCT,
    erp_pct: float = DEFAULT_ERP_PCT,
    g_term_pct: float = DEFAULT_TERMINAL_G_PCT,
    is_financial: bool = False,
) -> dict[str, Any]:
    """CAPM WACC, ROIC - WACC Economic Spread (EVA), Reverse DCF & 5x5 Sensitivity Matrix."""
    if is_financial:
        return {
            "available": False,
            "applicable": False,
            "note": "金融企业资本结构与自由现金流定义不同于非金融企业，标准 WACC / 自由现金流折现模型不适用（建议使用 P/B-ROE 或 DDM 框架）。",
        }
    row = sec_row or {}
    ratio = sec_ratio or {}
    mcap = _num(quote.get("market_cap"))
    price = _num(quote.get("price"))
    total_debt = _num(row.get("total_debt")) or 0.0
    cash = _num(row.get("cash")) or 0.0
    net_debt = total_debt - cash
    ev = (mcap + net_debt) if mcap is not None else None
    fcf = _num(row.get("fcf"))
    shares = _num(row.get("shares_diluted")) or _num(row.get("shares_outstanding"))
    if (shares is None or shares <= 0) and mcap and price and price > 0:
        shares = mcap / price

    eff_beta = max(0.35, min(2.5, beta)) if beta is not None else 1.0
    ke_pct = rf_pct + eff_beta * erp_pct
    interest = abs(_num(row.get("interest_expense")) or 0.0)
    raw_kd_pct = (interest / total_debt * 100.0) if (total_debt > 0 and interest > 0) else (rf_pct + 1.25)
    kd_pre_pct = max(3.0, min(11.0, raw_kd_pct))
    eff_tax = _num(ratio.get("effective_tax_rate"))
    tax_rate = (max(0.0, min(40.0, eff_tax)) / 100.0) if eff_tax is not None else DEFAULT_TAX_RATE
    kd_after_pct = kd_pre_pct * (1.0 - tax_rate)

    total_cap = (mcap or 0.0) + total_debt
    w_e = (mcap / total_cap) if (mcap and total_cap > 0) else 1.0
    w_d = 1.0 - w_e
    wacc_pct = max(5.5, min(16.0, w_e * ke_pct + w_d * kd_after_pct))
    roic_pct = _num(ratio.get("roic"))
    eva_spread = (roic_pct - wacc_pct) if roic_pct is not None else None

    wacc_dec = wacc_pct / 100.0
    g_term_dec = g_term_pct / 100.0
    implied_g5 = (
        _solve_implied_growth(ev, fcf, wacc_dec, g_term_dec)
        if (ev and ev > 0 and fcf and fcf > 0)
        else None
    )

    hist_fcf_cagr = _num((sec_trend or {}).get("fcf_cagr"))
    hist_rev_cagr = _num((sec_trend or {}).get("revenue_cagr"))
    anchor_raw = hist_fcf_cagr if hist_fcf_cagr is not None else (hist_rev_cagr if hist_rev_cagr is not None else 8.0)
    base_g5_pct = max(2.0, min(22.0, anchor_raw))

    wacc_grid = [round(wacc_pct + delta, 2) for delta in (-1.0, -0.5, 0.0, 0.5, 1.0)]
    g_grid = [1.5, 2.0, 2.5, 3.0, 3.5]
    matrix: list[list[dict[str, Any]]] = []
    base_fair_price = None
    if fcf and fcf > 0 and shares and shares > 0:
        for w_val in wacc_grid:
            row_cells: list[dict[str, Any]] = []
            for g_val in g_grid:
                ev_est = _two_stage_dcf_ev(fcf, base_g5_pct / 100.0, w_val / 100.0, g_val / 100.0)
                eq_est = (ev_est - net_debt) if ev_est is not None else None
                per_share = (eq_est / shares) if (eq_est is not None and eq_est > 0) else None
                upside = ((per_share / price - 1.0) * 100.0) if (per_share and price and price > 0) else None
                if w_val == round(wacc_pct, 2) and g_val == g_term_pct:
                    base_fair_price = per_share
                row_cells.append(
                    {
                        "wacc": w_val,
                        "g": g_val,
                        "price": _r(per_share, 2),
                        "upside_pct": _r(upside, 1),
                    }
                )
            matrix.append(row_cells)

    expectation_gap = (
        implied_g5 - hist_rev_cagr
        if (implied_g5 is not None and hist_rev_cagr is not None)
        else None
    )

    return {
        "available": True,
        "applicable": True,
        "wacc": _r(wacc_pct, 2),
        "ke": _r(ke_pct, 2),
        "kd_after": _r(kd_after_pct, 2),
        "rf": _r(rf_pct, 2),
        "erp": _r(erp_pct, 2),
        "beta_used": _r(eff_beta, 2),
        "weight_equity": _r(w_e * 100.0, 1),
        "weight_debt": _r(w_d * 100.0, 1),
        "tax_rate": _r(tax_rate * 100.0, 1),
        "roic": _r(roic_pct, 2),
        "eva_spread": _r(eva_spread, 2),
        "fcf_base": _r(fcf, 0),
        "net_debt": _r(net_debt, 0),
        "shares": _r(shares, 0),
        "current_price": _r(price, 2),
        "implied_g5_pct": _r(implied_g5, 1),
        "hist_fcf_cagr": _r(hist_fcf_cagr, 1),
        "hist_rev_cagr": _r(hist_rev_cagr, 1),
        "expectation_gap_pct": _r(expectation_gap, 1),
        "base_g5_pct": _r(base_g5_pct, 1),
        "terminal_g_pct": _r(g_term_pct, 1),
        "base_fair_price": _r(base_fair_price, 2),
        "wacc_axis": wacc_grid,
        "g_axis": g_grid,
        "matrix": matrix,
        "note": "采用两阶段自由现金流模型（前 5 年以假设增速复合增长，第 6–10 年线性收敛至永续增速 g），反推当前企业价值 EV 隐含的 5 年 FCF 复合增速；仅作预期锚定，非目标价预测。",
    }


def _executive_pillars(
    valuation: dict[str, Any],
    piotroski: dict[str, Any],
    altman: dict[str, Any],
    beneish: dict[str, Any],
    dupont: dict[str, Any],
    dcf: dict[str, Any],
    risk: dict[str, Any],
    technical: dict[str, Any],
) -> list[dict[str, Any]]:
    def _f(v: Any, d: int = 1, sfx: str = "", signed: bool = False) -> str:
        if v is None:
            return "—"
        return f"{float(v):+.{d}f}{sfx}" if signed else f"{float(v):.{d}f}{sfx}"

    # 1. Valuation & Expectations
    fcf_y = valuation.get("fcf_yield")
    imp_g = dcf.get("implied_g5_pct")
    pe_pct = valuation.get("pe_percentile")
    if imp_g is not None and dcf.get("hist_rev_cagr") is not None:
        gap = imp_g - dcf["hist_rev_cagr"]
        v_reg, v_tone = ("隐含预期克制", "ok") if gap <= 2 else (("预期基本匹配", "warning") if gap <= 8 else ("隐含高增长预期", "danger"))
    elif pe_pct is not None:
        v_reg, v_tone = ("行业偏低分位", "ok") if pe_pct <= 35 else (("行业中段分位", "warning") if pe_pct <= 70 else ("行业高位溢价", "danger"))
    else:
        v_reg, v_tone = "估值样本待补", "neutral"

    # 2. Quality & Accounting Forensics
    f_sc = piotroski.get("score")
    z_sc = altman.get("score")
    m_sc = beneish.get("score")
    if f_sc is not None:
        q_reg = f"F-Score {f_sc}/{piotroski.get('max_score', 9)}"
        q_tone = "ok" if f_sc >= 7 and (m_sc is None or m_sc <= -1.78) else ("danger" if f_sc <= 3 or (z_sc is not None and z_sc < 1.81) else "warning")
    else:
        q_reg, q_tone = "SEC 样本待补", "neutral"

    # 3. Capital Creation (ROIC vs WACC)
    eva = dcf.get("eva_spread")
    if not dcf.get("applicable", True):
        c_reg, c_tone = "金融口径（看 ROE）", "neutral"
    elif eva is not None:
        c_reg, c_tone = ("显著创造经济价值", "ok") if eva >= 5 else (("温和正利差", "warning") if eva >= 0 else ("低于资本成本", "danger"))
    else:
        c_reg, c_tone = "资本回报待补", "neutral"

    # 4. Risk, Beta & Relative Strength
    ex60 = risk.get("excess_60d")
    beta = risk.get("beta")
    if ex60 is not None:
        r_reg, r_tone = ("跑赢基准 SPY", "ok") if ex60 >= 3 else (("贴近基准波动", "warning") if ex60 > -5 else ("显著跑输基准", "danger"))
    else:
        r_reg, r_tone = "基准对齐不足", "neutral"

    # 5. Technical Trend Structure
    last = technical.get("last")
    ma50, ma200 = technical.get("ma50"), technical.get("ma200")
    if last and ma50 and ma200:
        if last > ma50 > ma200:
            t_reg, t_tone = "多头趋势排列", "ok"
        elif last < ma50 < ma200:
            t_reg, t_tone = "空头趋势排列", "danger"
        else:
            t_reg, t_tone = "震荡整理过渡", "warning"
    else:
        t_reg, t_tone = "均线样本不足", "neutral"

    return [
        {
            "id": "valuation",
            "title": "估值与市场隐含预期",
            "regime": v_reg,
            "tone": v_tone,
            "primary": f"隐含 5Y 增速 {_f(imp_g, 1, '%')}" if imp_g is not None else f"PE {_f(valuation.get('pe'), 1, 'x')} · EV/EBITDA {_f(valuation.get('ev_ebitda'), 1, 'x')}",
            "secondary": f"FCF 收益率 {_f(fcf_y, 2, '%')} · 股东回报率 {_f(valuation.get('shareholder_yield'), 2, '%')} · 行业 PE 分位 P{_f(pe_pct, 0)}",
            "watch": "若隐含增速显著高于历史营收/FCF CAGR，一旦业绩指引不及预期易触发估值压缩。",
        },
        {
            "id": "quality",
            "title": "财务质量与取证体检",
            "regime": q_reg,
            "tone": q_tone,
            "primary": f"F {f_sc if f_sc is not None else '—'} · Z {_f(z_sc, 2)} · M {_f(m_sc, 2)}",
            "secondary": f"SBC/营收 {_f(valuation.get('sbc_to_revenue'), 1, '%')} · {dupont.get('driver') or '杜邦拆解核对 ROE 来源'}",
            "watch": "重点跟踪 OCF/净利润转化率、应收账款天数（DSRI）与净股本稀释变化。",
        },
        {
            "id": "moat",
            "title": "资本回报与经济利润",
            "regime": c_reg,
            "tone": c_tone,
            "primary": f"ROIC {_f(dcf.get('roic'), 1, '%')} vs WACC {_f(dcf.get('wacc'), 1, '%')}" if dcf.get("applicable", True) else f"ROE {_f((dupont.get('latest') or {}).get('roe'), 1, '%')}",
            "secondary": f"经济利差 {_f(eva, 1, ' pp', True)} · 净负债/EBITDA {_f(valuation.get('net_debt_to_ebitda'), 2, 'x')}",
            "watch": "ROIC 持续高于 WACC 且资本开支不侵蚀自由现金流，方能验证护城河延续。",
        },
        {
            "id": "factor",
            "title": "风险因子与相对强弱",
            "regime": r_reg,
            "tone": r_tone,
            "primary": f"β {_f(beta, 2)} · α {_f(risk.get('alpha_ann'), 1, '%', True)}",
            "secondary": f"60D 超额 {_f(ex60, 1, '%', True)} · Sharpe {_f(risk.get('sharpe'), 2)} · 12−1M {_f(risk.get('mom_12_1'), 1, '%', True)}",
            "watch": "高 Beta 与高特质波动标的需结合大盘波动率（VIX）与回撤控制仓位。",
        },
        {
            "id": "trend",
            "title": "技术趋势与位置结构",
            "regime": t_reg,
            "tone": t_tone,
            "primary": f"RSI {_f(technical.get('rsi'), 1)} · 距 52W 高 {_f(technical.get('from_high'), 1, '%')}",
            "secondary": f"MA50 {_f(ma50, 2)} · MA200 {_f(ma200, 2)} · 近 3 月 {_f(technical.get('ret_3m'), 1, '%', True)}",
            "watch": "价格有效跌破 200 日均线且相对强弱 RS 转弱时，需警惕中期趋势反转。",
        },
    ]


def pit_valuation_bands(
    bars: list[dict[str, Any]],
    quarterly_rows: list[dict[str, Any]],
    annual_rows: list[dict[str, Any]],
    *,
    is_financial: bool = False,
) -> dict[str, Any]:
    """Point-in-Time historical valuation bands (strictly filed <= bar_date, zero look-ahead bias)."""
    price_bars = [
        (str(b["t"])[:10], float(b["c"]))
        for b in (bars or [])
        if b.get("t") and _num(b.get("c")) and float(b["c"]) > 0
    ]
    if len(price_bars) < 40 or (not annual_rows and not quarterly_rows):
        return {"available": False, "bands": {}}

    def _effective_filed(row: dict[str, Any], default_lag: int) -> str:
        f = str(row.get("first_filed") or row.get("filed") or "").strip()[:10]
        if len(f) == 10:
            return f
        d = str(row.get("date") or "")[:10]
        if len(d) != 10:
            return "9999-12-31"
        from datetime import date, timedelta
        try:
            return (date.fromisoformat(d) + timedelta(days=default_lag)).isoformat()
        except ValueError:
            return "9999-12-31"

    # Build chronological disclosure ledger of (filed_date, eps_ttm, fcf_ps_ttm, bvps)
    from datetime import date, timedelta

    def _iso(val: Any) -> date | None:
        try:
            return date.fromisoformat(str(val or "")[:10])
        except ValueError:
            return None

    events: list[tuple[str, float | None, float | None, float | None]] = []
    # Annual disclosures (exact 12M duration)
    for row in annual_rows or []:
        f_date = _effective_filed(row, 65)
        sh = _num(row.get("shares_diluted")) or _num(row.get("shares_outstanding"))
        eps = _num(row.get("eps_diluted"))
        if eps is None and sh and sh > 0 and _num(row.get("net_income")) is not None:
            eps = float(row["net_income"]) / sh
        fcf_ps = (float(row["fcf"]) / sh) if (sh and sh > 0 and _num(row.get("fcf")) is not None) else None
        bvps = (float(row["equity"]) / sh) if (sh and sh > 0 and _num(row.get("equity")) is not None) else None
        events.append((f_date, eps, fcf_ps, bvps))

    # Synthesize Q4 rows from (FY - Q1 - Q2 - Q3) since SEC 10-K omits standalone 90d Q4,
    # then strictly require 4 calendar-consecutive quarters (240 <= span <= 305 days) for rolling TTM.
    q_by_date: dict[str, dict[str, Any]] = {
        str(r.get("date") or "")[:10]: dict(r)
        for r in (quarterly_rows or [])
        if _iso(r.get("date")) is not None
    }
    for ann in annual_rows or []:
        fy_end = _iso(ann.get("date"))
        if not fy_end:
            continue
        fy_key = fy_end.isoformat()
        if fy_key in q_by_date:
            continue
        prior_qs = [
            q_by_date[k]
            for k in sorted(q_by_date)
            if (d_q := _iso(k)) is not None and 45 <= (fy_end - d_q).days <= 315
        ]
        if len(prior_qs) == 3:
            ni_fy = _num(ann.get("net_income"))
            ni_qs = [_num(r.get("net_income")) for r in prior_qs]
            q4_ni = (ni_fy - sum(ni_qs)) if (ni_fy is not None and all(v is not None for v in ni_qs)) else None
            fcf_fy = _num(ann.get("fcf"))
            fcf_qs = [_num(r.get("fcf")) for r in prior_qs]
            q4_fcf = (fcf_fy - sum(fcf_qs)) if (fcf_fy is not None and all(v is not None for v in fcf_qs)) else None
            q_by_date[fy_key] = {
                "date": fy_key,
                "first_filed": ann.get("first_filed") or ann.get("filed"),
                "filed": ann.get("filed"),
                "net_income": q4_ni,
                "fcf": q4_fcf,
                "equity": ann.get("equity"),
                "shares_diluted": ann.get("shares_diluted"),
                "shares_outstanding": ann.get("shares_outstanding"),
            }

    q_sorted = [q_by_date[k] for k in sorted(q_by_date)]
    for i in range(3, len(q_sorted)):
        win = q_sorted[i - 3 : i + 1]
        d_first, d_last = _iso(win[0].get("date")), _iso(win[-1].get("date"))
        if not d_first or not d_last:
            continue
        span_days = (d_last - d_first).days
        if not (240 <= span_days <= 305):
            continue
        latest = win[-1]
        f_date = _effective_filed(latest, 45)
        sh = _num(latest.get("shares_diluted")) or _num(latest.get("shares_outstanding"))
        if not sh or sh <= 0:
            continue
        nis = [_num(r.get("net_income")) for r in win]
        fcfs = [_num(r.get("fcf")) for r in win]
        eps = (sum(nis) / sh) if all(v is not None for v in nis) else None
        fcf_ps = (sum(fcfs) / sh) if all(v is not None for v in fcfs) else None
        bvps = (float(latest["equity"]) / sh) if _num(latest.get("equity")) is not None else None
        events.append((f_date, eps, fcf_ps, bvps))

    events.sort(key=lambda item: item[0])
    if not events:
        return {"available": False, "bands": {}}

    # Sample weekly (every 5 trading days + latest) to keep payload crisp
    sampled_bars = price_bars[::5]
    if sampled_bars[-1][0] != price_bars[-1][0]:
        sampled_bars.append(price_bars[-1])

    pe_pts: list[dict[str, Any]] = []
    pfcf_pts: list[dict[str, Any]] = []
    pb_pts: list[dict[str, Any]] = []
    ptr = -1
    cur_eps = cur_fcf = cur_bv = None
    for day, px in sampled_bars:
        while ptr + 1 < len(events) and events[ptr + 1][0] <= day:
            ptr += 1
            _, e_v, f_v, b_v = events[ptr]
            if e_v is not None:
                cur_eps = e_v
            if f_v is not None:
                cur_fcf = f_v
            if b_v is not None:
                cur_bv = b_v
        if cur_eps is not None and cur_eps > 0:
            mult = px / cur_eps
            if 1.0 <= mult <= 160.0:
                pe_pts.append({"d": day, "v": round(mult, 2)})
        if not is_financial and cur_fcf is not None and cur_fcf > 0:
            mult = px / cur_fcf
            if 1.0 <= mult <= 200.0:
                pfcf_pts.append({"d": day, "v": round(mult, 2)})
        if cur_bv is not None and cur_bv > 0:
            mult = px / cur_bv
            if 0.2 <= mult <= 80.0:
                pb_pts.append({"d": day, "v": round(mult, 2)})

    def _summarize(label: str, pts: list[dict[str, Any]]) -> dict[str, Any] | None:
        if len(pts) < 12:
            return None
        vals = np.array([p["v"] for p in pts], dtype=float)
        cur = float(vals[-1])
        med = float(np.median(vals))
        mean = float(np.mean(vals))
        sd = float(np.std(vals, ddof=1)) if len(vals) > 2 else 0.0
        pct = float(np.mean(vals <= cur) * 100.0)
        return {
            "label": label,
            "current": _r(cur, 2),
            "median": _r(med, 2),
            "mean": _r(mean, 2),
            "plus_1sd": _r(med + sd, 2),
            "minus_1sd": _r(max(0.0, med - sd), 2),
            "percentile": _r(pct, 1),
            "observations": len(pts),
            "start": pts[0]["d"],
            "end": pts[-1]["d"],
            "series": pts,
        }

    bands: dict[str, Any] = {}
    for key, label, pts in (
        ("pe", "P/E (PIT TTM)", pe_pts),
        ("pfcf", "P/FCF (PIT TTM)", pfcf_pts),
        ("pb", "P/B (PIT 净资产)", pb_pts),
    ):
        summary = _summarize(label, pts)
        if summary:
            bands[key] = summary

    default_key = "pb" if (is_financial and "pb" in bands) else ("pe" if "pe" in bands else next(iter(bands), None))
    return {
        "available": bool(bands),
        "default_key": default_key,
        "bands": bands,
        "note": "严格按 SEC 申报日（filed ≤ 交易日）构建 Point-in-Time 历史估值带，杜绝财报前视偏差；亏损或负现金流时段留空不插值。",
    }


def tsr_decomposition(bars: list[dict[str, Any]], annual_rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Log-additive multi-year Price/TSR return decomposition: Revenue + Margin + Buyback/Dilution + Multiple."""
    if not bars or len(annual_rows or []) < 2:
        return {"available": False, "items": []}

    bar_map = [(str(b["t"])[:10], float(b["c"])) for b in bars if b.get("t") and _num(b.get("c")) and float(b["c"]) > 0]
    if len(bar_map) < 20:
        return {"available": False, "items": []}

    def _price_near(target: str) -> tuple[str, float] | None:
        # Find first trading day on or after target (or nearest within 30 days)
        for day, px in bar_map:
            if day >= target:
                return day, px
        return bar_map[-1]

    # Choose oldest valid annual row within bar history (ideally 3–5 years span)
    first_bar_day = bar_map[0][0]
    eligible = [
        r for r in annual_rows
        if str(r.get("first_filed") or r.get("filed") or r.get("date") or "")[:10] >= first_bar_day
        and _num(r.get("revenue")) and float(r["revenue"]) > 0
        and _num(r.get("net_income")) and float(r["net_income"]) > 0
        and (_num(r.get("shares_diluted")) or _num(r.get("shares_outstanding")))
    ]
    if len(eligible) < 2:
        return {"available": False, "items": []}

    start_row, end_row = eligible[0], eligible[-1]
    d0_ref = str(start_row.get("first_filed") or start_row.get("filed") or start_row.get("date"))[:10]
    d1_ref = bar_map[-1][0]
    p0_pair = _price_near(d0_ref)
    if not p0_pair or p0_pair[0] >= d1_ref:
        return {"available": False, "items": []}
    d0, p0 = p0_pair
    d1, p1 = bar_map[-1]

    from datetime import date
    try:
        years = max(1.0, (date.fromisoformat(d1) - date.fromisoformat(d0)).days / 365.25)
    except ValueError:
        return {"available": False, "items": []}
    if years < 0.8:
        return {"available": False, "items": []}

    rev0, rev1 = float(start_row["revenue"]), float(end_row["revenue"])
    ni0, ni1 = float(start_row["net_income"]), float(end_row["net_income"])
    sh0 = float(_num(start_row.get("shares_diluted")) or _num(start_row.get("shares_outstanding")))
    sh1 = float(_num(end_row.get("shares_diluted")) or _num(end_row.get("shares_outstanding")))
    if sh0 <= 0 or sh1 <= 0:
        return {"available": False, "items": []}

    nm0, nm1 = ni0 / rev0, ni1 / rev1
    eps0, eps1 = ni0 / sh0, ni1 / sh1
    pe0, pe1 = p0 / eps0, p1 / eps1
    if pe0 <= 0 or pe1 <= 0:
        return {"available": False, "items": []}

    ln_rev = math.log(rev1 / rev0) / years * 100.0
    ln_nm = math.log(nm1 / nm0) / years * 100.0
    ln_sh = math.log(sh0 / sh1) / years * 100.0  # positive when buybacks reduce shares
    ln_pe = math.log(pe1 / pe0) / years * 100.0
    ln_total = math.log(p1 / p0) / years * 100.0
    price_cagr = ((p1 / p0) ** (1.0 / years) - 1.0) * 100.0

    items = [
        {"key": "revenue", "label": "营收增长", "value": _r(ln_rev, 1)},
        {"key": "margin", "label": "净利率变化", "value": _r(ln_nm, 1)},
        {"key": "shares", "label": "回购/稀释", "value": _r(ln_sh, 1)},
        {"key": "multiple", "label": "估值扩张", "value": _r(ln_pe, 1)},
        {"key": "total", "label": "年化对数回报", "value": _r(ln_total, 1), "total": True},
    ]
    return {
        "available": True,
        "years": _r(years, 1),
        "start_date": d0,
        "end_date": d1,
        "price_cagr": _r(price_cagr, 1),
        "items": items,
        "note": f"区间 {d0} 至 {d1}（{years:.1f} 年）采用严格可加对数分解 ln(P₁/P₀) = 营收 + 净利率 + 股本缩减 + 估值变化（年化 %，不含股息再投资）。",
    }


def sector_and_credit_lens(
    quote: dict[str, Any],
    sec_row: dict[str, Any] | None,
    sec_ratio: dict[str, Any] | None,
    sec_payload: dict[str, Any] | None,
    dcf: dict[str, Any],
    risk: dict[str, Any],
    *,
    is_financial: bool = False,
    rf_pct: float = DEFAULT_RF_PCT,
) -> dict[str, Any]:
    """Sector-specific lens (Residual Income P/B-ROE for banks, RPO/ROIC/Lease/Debt Maturity for corporates)."""
    row = sec_row or {}
    ratio = sec_ratio or {}
    sec = sec_payload or {}
    beta = _num(risk.get("beta"))
    eff_beta = max(0.35, min(2.5, beta)) if beta is not None else 1.0
    ke_pct = rf_pct + eff_beta * DEFAULT_ERP_PCT

    financial_rim = None
    if is_financial:
        roe = _num(ratio.get("roe"))
        pb = _num(quote.get("pb"))
        g = DEFAULT_TERMINAL_G_PCT
        fair_pb = ((roe - g) / (ke_pct - g)) if (roe is not None and ke_pct > g + 0.5) else None
        implied_roe = (pb * (ke_pct - g) + g) if (pb is not None and pb > 0) else None
        financial_rim = {
            "roe": _r(roe, 1),
            "ke": _r(ke_pct, 2),
            "g": g,
            "current_pb": _r(pb, 2),
            "fair_pb": _r(fair_pb, 2) if (fair_pb is not None and fair_pb > 0) else None,
            "implied_roe": _r(implied_roe, 1),
            "note": "金融企业适用剩余收益稳态估值模型 P/B = (ROE − g) / (Ke − g)，反推当前 P/B 隐含的永续 ROE 要求。",
        }

    return {
        "is_financial": is_financial,
        "financial_rim": financial_rim,
        "roic_ex_goodwill": _r(_num(ratio.get("roic_ex_goodwill")), 2),
        "incremental_roic_3y": _r(_num(ratio.get("incremental_roic_3y")), 2),
        "roic_tax_assumed": bool(ratio.get("roic_tax_assumed")),
        "rpo": _r(_num(row.get("rpo")), 0),
        "rpo_to_revenue": _r(_num(ratio.get("rpo_to_revenue")), 1),
        "deferred_revenue": _r(_num(row.get("deferred_revenue")), 0),
        "operating_lease_liability": _r(_num(row.get("operating_lease_liability")), 0),
        "debt_to_equity": _r(_num(ratio.get("debt_to_equity")), 2),
        "liabilities_to_equity": _r(_num(ratio.get("liabilities_to_equity")), 2),
        "debt_maturity": sec.get("debt_maturity") or [],
        "restatements": sec.get("restatements") or {"count": 0, "items": []},
        "tag_audit": sec.get("tag_audit") or {},
    }


def build_research(
    *,
    symbol: str,
    quote: dict[str, Any],
    sec_payload: dict[str, Any] | None,
    bars: list[dict[str, Any]],
    spy_bars: list[dict[str, Any]],
    score: dict[str, Any] | None = None,
    rf_pct: float = DEFAULT_RF_PCT,
) -> dict[str, Any]:
    """Assemble the full institutional & academic stock research report."""
    sec = sec_payload or {}
    annual_rows = ((sec.get("annual") or {}).get("rows") or []) if sec.get("available") else []
    annual_ratios = ((sec.get("annual") or {}).get("ratios") or []) if sec.get("available") else []
    quarterly_rows = ((sec.get("quarterly") or {}).get("rows") or []) if sec.get("available") else []
    latest_row = annual_rows[-1] if annual_rows else None
    latest_ratio = annual_ratios[-1] if annual_ratios else None
    industry = str(quote.get("industry") or "")
    is_fin = _is_financial(industry, bool(sec.get("is_financial")))

    valuation = enterprise_valuation(quote, latest_row, (score or {}).get("metrics"), rf_pct=rf_pct)
    piotroski = piotroski_f_score(annual_rows)
    altman = altman_z_score(latest_row, _num(quote.get("market_cap")), is_financial=is_fin)
    beneish = beneish_m_score(annual_rows, is_financial=is_fin)
    dupont = dupont_five_factor(annual_rows)
    risk = factor_risk_profile(bars, spy_bars, rf_pct=rf_pct)
    dcf = roic_wacc_and_dcf(
        quote,
        latest_row,
        latest_ratio,
        sec.get("trend"),
        risk.get("beta"),
        rf_pct=rf_pct,
        is_financial=is_fin,
    )
    pit_bands = pit_valuation_bands(bars, quarterly_rows, annual_rows, is_financial=is_fin)
    tsr = tsr_decomposition(bars, annual_rows)
    lens = sector_and_credit_lens(
        quote, latest_row, latest_ratio, sec, dcf, risk, is_financial=is_fin, rf_pct=rf_pct
    )
    technical = (score or {}).get("technical") or {}
    pillars = _executive_pillars(valuation, piotroski, altman, beneish, dupont, dcf, risk, technical)

    return {
        "symbol": symbol.upper(),
        "is_financial": is_fin,
        "sec_available": bool(sec.get("available") and annual_rows),
        "sec_as_of": latest_row.get("date") if latest_row else None,
        "pillars": pillars,
        "valuation": valuation,
        "pit_bands": pit_bands,
        "tsr": tsr,
        "sector_lens": lens,
        "piotroski": piotroski,
        "altman": altman,
        "beneish": beneish,
        "dupont": dupont,
        "dcf": dcf,
        "factor_risk": risk,
        "methodology_note": (
            "本框架严格基于 SEC EDGAR XBRL 申报数据（含经营租赁 ASC 842、短期投资、债务到期分布与申报日 PIT 戳）、"
            "日频复权行情与标普 500（SPY）基准构造：涵盖 PIT 历史估值带、TSR 对数回报分解、Piotroski F-Score（2000）、"
            "Altman Z-Score（1968）、Beneish M-Score（1999）、五因子杜邦分解、CAPM 因子、两阶段反推 DCF（Expectations Investing）"
            "及金融股剩余收益模型（P/B-ROE）。所有假设均透明可调，不输出黑箱目标价或买卖建议。"
        ),
    }
