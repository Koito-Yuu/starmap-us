"""Institutional macroeconomic theory & practitioner desk analytics.

Implements auditable, strictly date-aligned macroeconomic frameworks used by
central-bank research teams and global macro desks:
- CBO Output Gap & Okun's Law (GDPC1 vs GDPPOT)
- Beveridge Curve (UNRATE vs JTSJOR), V/U tightness, Quits, and CBO NAIRU gap
- Taylor (1993), Balanced-Approach (Yellen / Fed MPR), and Inertial policy rules
  with transparent r* sensitivity (0.5%, 1.0%, 1.5%) & Treasury-implied rate path
- Structural Inflation decomposition (Core Goods, Core Services, Shelter, Sticky CPI)
- Fed Board Kim-Wright 10Y Term Premium & Fiscal-Monetary backdrop
- Multi-horizon Yield Curve snapshots & per-tenor bp shift vectors
- NBER Recession spans (USREC) & Leading-Coincident-Lagging (LCL) practitioner matrix
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Callable

Point = dict[str, Any]

R_STAR_SCENARIOS = (0.5, 1.0, 1.5)
CURVE_HORIZONS = (
    ("1w", "1 周前", 7),
    ("1m", "1 月前", 30),
    ("3m", "3 月前", 90),
    ("6m", "6 月前", 182),
    ("1y", "1 年前", 365),
    ("2y", "2 年前", 730),
)


def _last(points: list[Point]) -> Point | None:
    return points[-1] if points else None


def _val(points: list[Point]) -> float | None:
    item = _last(points)
    return item["v"] if item else None


def _dt(points: list[Point]) -> str | None:
    item = _last(points)
    return item["d"] if item else None


def _delta(points: list[Point], back: int) -> float | None:
    if back < 1 or len(points) <= back:
        return None
    return round(points[-1]["v"] - points[-1 - back]["v"], 4)


def _pct(points: list[Point], current: float | None = None, min_obs: int = 16) -> float | None:
    vals = [p["v"] for p in points if p.get("v") is not None]
    if len(vals) < min_obs:
        return None
    target = vals[-1] if current is None else current
    if target is None:
        return None
    return round(sum(1 for v in vals if v <= target) / len(vals) * 100, 1)


def _quarter_key(day: str) -> str | None:
    try:
        year = int(day[:4])
        month = int(day[5:7])
        q_month = ((month - 1) // 3) * 3 + 1
        return f"{year:04d}-{q_month:02d}-01"
    except (TypeError, ValueError):
        return None


def _yoy_simple(points: list[Point], periods: int = 12) -> list[Point]:
    if len(points) <= periods:
        return []
    if periods == 12:
        by_m: dict[int, float] = {}
        for p in points:
            try:
                m = int(p["d"][:4]) * 12 + int(p["d"][5:7]) - 1
            except (TypeError, ValueError):
                return []
            by_m[m] = p["v"]
        out = []
        for p in points:
            m = int(p["d"][:4]) * 12 + int(p["d"][5:7]) - 1
            prev = by_m.get(m - 12)
            if prev and prev > 0:
                out.append({"d": p["d"], "v": round((p["v"] / prev - 1) * 100, 2)})
        return out
    out = []
    for i in range(periods, len(points)):
        prev = points[i - periods]["v"]
        if prev and prev > 0:
            out.append({"d": points[i]["d"], "v": round((points[i]["v"] / prev - 1) * 100, 2)})
    return out


def _ann3_monthly(points: list[Point]) -> list[Point]:
    if len(points) <= 3:
        return []
    by_m: dict[int, float] = {}
    for p in points:
        try:
            by_m[int(p["d"][:4]) * 12 + int(p["d"][5:7]) - 1] = p["v"]
        except (TypeError, ValueError):
            return []
    out = []
    for p in points:
        m = int(p["d"][:4]) * 12 + int(p["d"][5:7]) - 1
        base = by_m.get(m - 3)
        if base and base > 0 and p["v"] >= 0:
            out.append({"d": p["d"], "v": round(((p["v"] / base) ** 4 - 1) * 100, 2)})
    return out


def output_gap_analysis(gdpc1: list[Point], gdppot: list[Point]) -> dict[str, Any]:
    """Exact quarterly CBO output gap = (GDPC1 / GDPPOT - 1) * 100 on realized quarters only."""
    pot_map = {p["d"]: p["v"] for p in gdppot if p.get("v") and p["v"] > 0}
    gap_series: list[Point] = []
    for p in gdpc1:
        if p.get("v") is None or p["d"] not in pot_map:
            continue
        pot = pot_map[p["d"]]
        gap_series.append({"d": p["d"], "v": round((p["v"] / pot - 1) * 100, 2)})
    gap_series.sort(key=lambda item: item["d"])
    real_yoy = _yoy_simple(gdpc1, 4)
    # Match potential GDP YoY only up to latest realized GDP quarter.
    latest_real = _dt(gdpc1)
    pot_realized = [p for p in gdppot if latest_real and p["d"] <= latest_real]
    pot_yoy = _yoy_simple(pot_realized, 4)
    latest_gap = _val(gap_series)
    stance = (
        "unknown"
        if latest_gap is None
        else ("overheating" if latest_gap >= 1.0 else ("above_potential" if latest_gap >= 0 else ("below_potential" if latest_gap > -1.5 else "recessionary_slack")))
    )
    stance_label = {
        "overheating": "高于潜在产出（偏热）",
        "above_potential": "高于潜在产出（温和扩张）",
        "below_potential": "低于潜在产出（温和松弛）",
        "recessionary_slack": "显著负产出缺口",
        "unknown": "数据不足",
    }[stance]
    return {
        "output_gap_pct": latest_gap,
        "output_gap_change_1y": _delta(gap_series, 4),
        "output_gap_percentile": _pct(gap_series, min_obs=12),
        "real_gdp_yoy": _val(real_yoy),
        "potential_gdp_yoy": _val(pot_yoy),
        "stance": stance,
        "stance_label": stance_label,
        "as_of": _dt(gap_series),
        "series": {
            "output_gap": gap_series,
            "real_gdp_yoy": real_yoy,
            "potential_gdp_yoy": pot_yoy,
        },
        "note": "产出缺口=(实际 GDP GDPC1 / CBO 潜在产出 GDPPOT − 1)×100%；严格按已公布季度交集对齐，不引入 CBO 远期预测。",
    }


def beveridge_and_labor_slack(
    unrate: list[Point],
    nrou: list[Point],
    jtsjor: list[Point],
    jtsjol: list[Point],
    unemploy: list[Point],
    jtsqur: list[Point],
) -> dict[str, Any]:
    """Beveridge Curve (UNRATE x JTSJOR), CBO unemployment gap, V/U ratio & quits rate."""
    nrou_map = {p["d"]: p["v"] for p in nrou if p.get("v") is not None}
    unemp_gap: list[Point] = []
    nrou_aligned: list[Point] = []
    for p in unrate:
        qk = _quarter_key(p["d"])
        if qk and qk in nrou_map and p.get("v") is not None:
            nrou_aligned.append({"d": p["d"], "v": round(nrou_map[qk], 2)})
            unemp_gap.append({"d": p["d"], "v": round(p["v"] - nrou_map[qk], 2)})

    u_map = {str(p["d"])[:7]: p["v"] for p in unrate if p.get("v") is not None}
    jo_map = {str(p["d"])[:7]: p["v"] for p in jtsjor if p.get("v") is not None}
    bev_months = sorted(set(u_map) & set(jo_map))[-72:]
    beveridge_trail = [
        {"date": f"{m}-01", "u": round(u_map[m], 2), "v": round(jo_map[m], 2)}
        for m in bev_months
    ]
    bev_current = beveridge_trail[-1] if beveridge_trail else None
    bev_shift = "样本不足"
    if len(beveridge_trail) >= 7:
        prev = beveridge_trail[-7]
        du = round(bev_current["u"] - prev["u"], 2)
        dv = round(bev_current["v"] - prev["v"], 2)
        if dv < -0.2 and abs(du) <= 0.25:
            bev_shift = "陡峭段垂直降温（空缺回落、失业稳定）"
        elif dv < -0.2 and du > 0.25:
            bev_shift = "平缓段右移（空缺降、失业升，需警惕松弛加速）"
        elif dv > 0.2 and du <= 0:
            bev_shift = "再紧缩上移（空缺升、失业稳/降）"
        else:
            bev_shift = f"6M 变动：失业 {du:+.2f} pp / 空缺率 {dv:+.2f} pp"

    jol_map = {str(p["d"])[:7]: p["v"] for p in jtsjol if p.get("v") is not None}
    unemp_lvl = {str(p["d"])[:7]: p["v"] for p in unemploy if p.get("v") is not None}
    vu_months = sorted(set(jol_map) & set(unemp_lvl))
    vu_series = [
        {"d": f"{m}-01", "v": round(jol_map[m] / unemp_lvl[m], 3)}
        for m in vu_months
        if unemp_lvl[m] > 0
    ]
    latest_vu = _val(vu_series)
    latest_gap = _val(unemp_gap)
    tightness = (
        "unknown"
        if latest_vu is None
        else ("overheated" if latest_vu >= 1.4 else ("tight" if latest_vu >= 1.1 else ("balanced" if latest_vu >= 0.85 else "slack")))
    )
    tightness_label = {
        "overheated": "明显过热（V/U ≥ 1.4）",
        "tight": "偏紧（V/U 1.1–1.4）",
        "balanced": "大致均衡（V/U 0.85–1.1）",
        "slack": "供需松弛（V/U < 0.85）",
        "unknown": "数据不足",
    }[tightness]

    return {
        "nrou": _val(nrou_aligned),
        "unemployment_gap": latest_gap,
        "unemployment_gap_as_of": _dt(unemp_gap),
        "job_openings_rate": _val(jtsjor),
        "vu_ratio": latest_vu,
        "vu_change_3m": _delta(vu_series, 3),
        "vu_percentile": _pct(vu_series),
        "vu_as_of": _dt(vu_series),
        "quits_rate": _val(jtsqur),
        "quits_change_3m": _delta(jtsqur, 3),
        "quits_percentile": _pct(jtsqur),
        "quits_as_of": _dt(jtsqur),
        "tightness": tightness,
        "tightness_label": tightness_label,
        "beveridge": {
            "current": bev_current,
            "trail": beveridge_trail,
            "shift_6m": bev_shift,
            "as_of": bev_current["date"] if bev_current else None,
        },
        "series": {
            "nrou": nrou_aligned,
            "unemployment_gap": unemp_gap,
            "vu_ratio": vu_series,
            "quits_rate": jtsqur,
            "job_openings_rate": jtsjor,
        },
        "note": "贝弗里奇曲线对齐月频失业率（UNRATE）与职位空缺率（JTSJOR）；V/U=职位空缺数/失业人数（JTSJOL/UNEMPLOY）；自然失业率缺口使用 CBO 官方 NROU 按季度匹配。",
    }


def taylor_rule_analysis(
    fedfunds: list[Point],
    effr: list[Point],
    core_pce_yoy: list[Point],
    unrate: list[Point],
    nrou: list[Point],
    output_gap: list[Point],
    dgs1: list[Point],
    dgs2: list[Point],
) -> dict[str, Any]:
    """Fed Monetary Policy Report rules (Taylor 1993, Balanced-Approach, Inertial) & market pricing."""
    pi_map = {str(p["d"])[:7]: p["v"] for p in core_pce_yoy if p.get("v") is not None}
    u_map = {str(p["d"])[:7]: p["v"] for p in unrate if p.get("v") is not None}
    ff_map = {str(p["d"])[:7]: p["v"] for p in fedfunds if p.get("v") is not None}
    nrou_q = {p["d"]: p["v"] for p in nrou if p.get("v") is not None}
    og_q = {p["d"]: p["v"] for p in output_gap if p.get("v") is not None}

    months = sorted(set(pi_map) & set(u_map))
    scenarios: dict[str, dict[str, Any]] = {}
    for r_star in R_STAR_SCENARIOS:
        key = f"{r_star:.1f}"
        balanced_series: list[Point] = []
        taylor93_series: list[Point] = []
        inertial_series: list[Point] = []
        prev_inertial: float | None = None
        for m in months:
            day = f"{m}-01"
            qk = _quarter_key(day)
            pi = pi_map[m]
            u = u_map[m]
            u_star = nrou_q.get(qk) if qk else None
            if u_star is not None:
                bal = r_star + pi + 0.5 * (pi - 2.0) + 2.0 * (u_star - u)
                bal_r = round(bal, 2)
                balanced_series.append({"d": day, "v": bal_r})
                if prev_inertial is None:
                    prev_inertial = ff_map.get(m, bal)
                prev_inertial = 0.85 * prev_inertial + 0.15 * bal
                inertial_series.append({"d": day, "v": round(prev_inertial, 2)})
            yg = og_q.get(qk) if qk else None
            if yg is not None:
                t93 = r_star + pi + 0.5 * (pi - 2.0) + 0.5 * yg
                taylor93_series.append({"d": day, "v": round(t93, 2)})
        scenarios[key] = {
            "r_star": r_star,
            "balanced": _val(balanced_series),
            "taylor_1993": _val(taylor93_series),
            "inertial": _val(inertial_series),
            "as_of": _dt(balanced_series) or _dt(taylor93_series),
            "series": {
                "balanced": balanced_series,
                "taylor_1993": taylor93_series,
                "inertial": inertial_series,
            },
        }

    base = scenarios["1.0"]
    current_rate = _val(effr) if _val(effr) is not None else _val(fedfunds)
    current_rate_as_of = _dt(effr) if _val(effr) is not None else _dt(fedfunds)
    bal_now = base["balanced"]
    t93_now = base["taylor_1993"]
    policy_gap_bp = (
        round((current_rate - bal_now) * 100, 0)
        if current_rate is not None and bal_now is not None
        else None
    )
    t93_gap_bp = (
        round((current_rate - t93_now) * 100, 0)
        if current_rate is not None and t93_now is not None
        else None
    )
    pi_now = _val(core_pce_yoy)
    real_effr = (
        round(current_rate - pi_now, 2)
        if current_rate is not None and pi_now is not None
        else None
    )
    real_vs_rstar_bp = (
        round((real_effr - 1.0) * 100, 0) if real_effr is not None else None
    )

    # Treasury front-end market-implied rate path proxy (exact common-day spreads).
    effr_map = {p["d"]: p["v"] for p in effr if p.get("v") is not None}
    d1_map = {p["d"]: p["v"] for p in dgs1 if p.get("v") is not None}
    d2_map = {p["d"]: p["v"] for p in dgs2 if p.get("v") is not None}
    c1 = sorted(set(effr_map) & set(d1_map))
    c2 = sorted(set(effr_map) & set(d2_map))
    sp_1y_series = [{"d": d, "v": round((d1_map[d] - effr_map[d]) * 100, 1)} for d in c1]
    sp_2y_series = [{"d": d, "v": round((d2_map[d] - effr_map[d]) * 100, 1)} for d in c2]
    sp_1y = _val(sp_1y_series)
    sp_2y = _val(sp_2y_series)

    if policy_gap_bp is None:
        stance, stance_label = "unknown", "数据不足"
    elif policy_gap_bp >= 75:
        stance, stance_label = "restrictive", "显著偏紧（高于规则）"
    elif policy_gap_bp >= 25:
        stance, stance_label = "mildly_restrictive", "温和偏紧"
    elif policy_gap_bp > -25:
        stance, stance_label = "neutral", "接近规则中性"
    else:
        stance, stance_label = "accommodative", "低于规则（偏松）"

    return {
        "baseline_r_star": 1.0,
        "current_rate": current_rate,
        "current_rate_as_of": current_rate_as_of,
        "balanced_rate": bal_now,
        "taylor_1993_rate": t93_now,
        "inertial_rate": base["inertial"],
        "policy_gap_bp": policy_gap_bp,
        "taylor_1993_gap_bp": t93_gap_bp,
        "ex_post_real_rate": real_effr,
        "real_vs_rstar_bp": real_vs_rstar_bp,
        "stance": stance,
        "stance_label": stance_label,
        "scenarios": scenarios,
        "market_pricing": {
            "spread_1y_effr_bp": sp_1y,
            "implied_1y_cuts_25bp": round(sp_1y / 25, 1) if sp_1y is not None else None,
            "spread_1y_as_of": _dt(sp_1y_series),
            "spread_2y_effr_bp": sp_2y,
            "implied_2y_cuts_25bp": round(sp_2y / 25, 1) if sp_2y is not None else None,
            "spread_2y_as_of": _dt(sp_2y_series),
            "series_1y": sp_1y_series,
            "series_2y": sp_2y_series,
            "note": "以 1Y/2Y 美债减 EFFR（共同交易日）作为债市利率路径定价代理（含期限溢价，非 CME 期货隐含概率）。",
        },
        "note": (
            "参照美联储《货币政策报告》标准规则：平衡法（Yellen 2012）= r* + 核心PCE + 0.5(核心PCE−2) + 2(NROU−UNRATE)；"
            "Taylor(1993) = r* + 核心PCE + 0.5(核心PCE−2) + 0.5×产出缺口；惯性规则平滑系数 ρ=0.85。"
            "提供 r* ∈ {0.5%, 1.0%, 1.5%} 敏感性对照，避免隐藏中性利率假设。"
        ),
    }


def inflation_structure(
    core_pce_yoy: list[Point],
    sticky_cpi: list[Point],
    shelter_raw: list[Point],
    core_goods_raw: list[Point],
    core_services_raw: list[Point],
) -> dict[str, Any]:
    """Structural decomposition: Core Goods vs Core Services vs Shelter vs Atlanta Fed Sticky CPI."""
    shelter_yoy = _yoy_simple(shelter_raw, 12)
    goods_yoy = _yoy_simple(core_goods_raw, 12)
    services_yoy = _yoy_simple(core_services_raw, 12)
    shelter_3m = _ann3_monthly(shelter_raw)
    goods_3m = _ann3_monthly(core_goods_raw)
    services_3m = _ann3_monthly(core_services_raw)

    g_map = {str(p["d"])[:7]: p["v"] for p in goods_yoy}
    s_map = {str(p["d"])[:7]: p["v"] for p in services_yoy}
    spread_months = sorted(set(g_map) & set(s_map))
    svc_goods_gap = [
        {"d": f"{m}-01", "v": round(s_map[m] - g_map[m], 2)} for m in spread_months
    ]
    sticky_val = _val(sticky_cpi)
    pce_val = _val(core_pce_yoy)
    return {
        "sticky_core_cpi": sticky_val,
        "sticky_change_3m": _delta(sticky_cpi, 3),
        "shelter_yoy": _val(shelter_yoy),
        "shelter_3m_ann": _val(shelter_3m),
        "core_goods_yoy": _val(goods_yoy),
        "core_goods_3m_ann": _val(goods_3m),
        "core_services_yoy": _val(services_yoy),
        "core_services_3m_ann": _val(services_3m),
        "services_minus_goods_pp": _val(svc_goods_gap),
        "sticky_minus_core_pce": round(sticky_val - pce_val, 2) if sticky_val is not None and pce_val is not None else None,
        "as_of": {
            "sticky_core_cpi": _dt(sticky_cpi),
            "shelter_yoy": _dt(shelter_yoy),
            "core_goods_yoy": _dt(goods_yoy),
            "core_services_yoy": _dt(services_yoy),
            "services_minus_goods_pp": _dt(svc_goods_gap),
        },
        "series": {
            "sticky_core_cpi": sticky_cpi,
            "shelter_yoy": shelter_yoy,
            "shelter_3m_ann": shelter_3m,
            "core_goods_yoy": goods_yoy,
            "core_goods_3m_ann": goods_3m,
            "core_services_yoy": services_yoy,
            "core_services_3m_ann": services_3m,
            "services_minus_goods": svc_goods_gap,
        },
        "note": "结构三拆解源自 BLS 季调分项（核心商品 CUSR0000SACL1E、核心服务 CUSR0000SASLE、住房 CUSR0000SAH1）与亚特兰大联储粘性核心 CPI（CORESTICKM159SFRBATL），用于区分商品通缩与服务/房租粘性。",
    }


def term_premium_and_fiscal(
    dgs10: list[Point],
    tp10: list[Point],
    debt_gdp: list[Point],
    deficit_gdp: list[Point],
) -> dict[str, Any]:
    """Fed Board Kim-Wright 10Y Term Premium decomposition + Federal fiscal sustainability."""
    nom_map = {p["d"]: p["v"] for p in dgs10 if p.get("v") is not None}
    tp_map = {p["d"]: p["v"] for p in tp10 if p.get("v") is not None}
    common = sorted(set(nom_map) & set(tp_map))
    exp_path = [{"d": d, "v": round(nom_map[d] - tp_map[d], 3)} for d in common]
    tp_aligned = [{"d": d, "v": round(tp_map[d], 3)} for d in common]

    def _chg_bp(pts: list[Point], back: int) -> float | None:
        d = _delta(pts, back)
        return round(d * 100, 1) if d is not None else None

    tp_1m = _chg_bp(tp_aligned, 21)
    exp_1m = _chg_bp(exp_path, 21)
    driver_1m = "数据不足"
    if tp_1m is not None and exp_1m is not None:
        if abs(tp_1m) >= abs(exp_1m) * 1.15:
            driver_1m = "近 1 月 10Y 变动由期限溢价主导（财政/供需定价）"
        elif abs(exp_1m) >= abs(tp_1m) * 1.15:
            driver_1m = "近 1 月 10Y 变动由预期利率路径主导（货币政策定价）"
        else:
            driver_1m = "近 1 月预期路径与期限溢价共同驱动"

    return {
        "term_premium_10y": _val(tp_aligned),
        "expected_path_10y": _val(exp_path),
        "nominal_10y": nom_map[common[-1]] if common else None,
        "tp_change_1m_bp": tp_1m,
        "tp_change_3m_bp": _chg_bp(tp_aligned, 63),
        "exp_change_1m_bp": exp_1m,
        "exp_change_3m_bp": _chg_bp(exp_path, 63),
        "tp_percentile": _pct(tp_aligned),
        "driver_1m": driver_1m,
        "as_of": _dt(tp_aligned),
        "fiscal": {
            "debt_to_gdp": _val(debt_gdp),
            "debt_to_gdp_change_1y": _delta(debt_gdp, 4),
            "debt_as_of": _dt(debt_gdp),
            "deficit_to_gdp": _val(deficit_gdp),
            "deficit_as_of": _dt(deficit_gdp),
            "series": {
                "debt_to_gdp": debt_gdp,
                "deficit_to_gdp": deficit_gdp,
            },
        },
        "series": {
            "term_premium_10y": tp_aligned,
            "expected_path_10y": exp_path,
        },
        "note": "10Y 名义收益率按共同交易日分解为美联储 Kim-Wright 期限溢价（THREEFYTP10）与预期短期利率路径（DGS10 − THREEFYTP10）；财政背景采用联邦总债务占 GDP（GFDEGDQ188S）与年度财政赤字占 GDP（FYFSGDA188S）。",
    }


def nber_recession_spans(usrec: list[Point]) -> list[dict[str, str]]:
    """Extract contiguous official NBER recession [start, end] intervals from USREC."""
    spans: list[dict[str, str]] = []
    start: str | None = None
    last_on: str | None = None
    for p in sorted(usrec, key=lambda item: item["d"]):
        active = bool(p.get("v") is not None and float(p["v"]) >= 0.5)
        if active and start is None:
            start = p["d"]
            last_on = p["d"]
        elif active:
            last_on = p["d"]
        elif not active and start is not None:
            spans.append({"start": start, "end": p["d"]})
            start = None
            last_on = None
    if start is not None and last_on is not None:
        spans.append({"start": start, "end": last_on})
    return spans


def multi_horizon_curves(
    raw: dict[str, list[Point]],
    curve_snapshot_fn: Callable[[dict[str, list[Point]], str | None], tuple[list[Point], str | None]],
) -> dict[str, Any]:
    """Compute exact common-date 8-tenor curve snapshots across 1W/1M/3M/6M/1Y/2Y & bp shifts."""
    current, anchor = curve_snapshot_fn(raw, None)
    cur_map = {item["term"]: item["value"] for item in current}
    snapshots: dict[str, dict[str, Any]] = {}
    shifts: dict[str, list[dict[str, Any]]] = {}
    if anchor:
        anchor_dt = datetime.strptime(anchor, "%Y-%m-%d")
        for key, label, days in CURVE_HORIZONS:
            target = (anchor_dt - timedelta(days=days)).strftime("%Y-%m-%d")
            snap, snap_as_of = curve_snapshot_fn(raw, target)
            snapshots[key] = {"label": label, "as_of": snap_as_of, "points": snap}
            shifts[key] = [
                {
                    "term": item["term"],
                    "shift_bp": (
                        round((cur_map[item["term"]] - item["value"]) * 100, 1)
                        if cur_map.get(item["term"]) is not None and item.get("value") is not None
                        else None
                    ),
                }
                for item in snap
            ]
    else:
        for key, label, _ in CURVE_HORIZONS:
            snapshots[key] = {"label": label, "as_of": None, "points": []}
            shifts[key] = []
    return {
        "current": current,
        "as_of": anchor,
        "snapshots": snapshots,
        "shifts_bp": shifts,
    }


def _pillar(
    pillar_id: str,
    title: str,
    regime: str,
    tone: str,
    primary: str,
    secondary: str,
    watch: str,
    section: str,
) -> dict[str, Any]:
    return {
        "id": pillar_id,
        "title": title,
        "regime": regime,
        "tone": tone,
        "primary": primary,
        "secondary": secondary,
        "watch": watch,
        "section": section,
    }


def macro_framework_synthesis(
    *,
    growth: dict[str, Any],
    output_gap: dict[str, Any],
    inflation: dict[str, Any],
    infl_struct: dict[str, Any],
    labor: dict[str, Any],
    labor_slack: dict[str, Any],
    taylor: dict[str, Any],
    term_premium: dict[str, Any],
    credit: dict[str, Any],
    liquidity: dict[str, Any],
    curve: dict[str, Any],
) -> dict[str, Any]:
    """Rule-based, strictly auditable 5-pillar executive regime + Leading/Coincident/Lagging scorecard."""
    def _f(v: Any, d: int = 2, suffix: str = "", signed: bool = False) -> str:
        if v is None:
            return "—"
        return f"{float(v):+.{d}f}{suffix}" if signed else f"{float(v):.{d}f}{suffix}"

    # 1. Growth & Output Gap
    og = output_gap.get("output_gap_pct")
    cfnai = growth.get("cfnai_3m")
    if og is None and cfnai is None:
        g_reg, g_tone = "数据待补", "neutral"
    elif (og is not None and og > 0.5) and (cfnai is None or cfnai >= 0):
        g_reg, g_tone = "高于潜在扩张", "ok"
    elif (cfnai is not None and cfnai < -0.35) or (og is not None and og < -0.5):
        g_reg, g_tone = "低于趋势放缓", "danger"
    else:
        g_reg, g_tone = "贴近潜在平稳", "warning"

    # 2. Structural Inflation
    pce = inflation.get("core_pce_yoy")
    pce3 = inflation.get("core_pce_3m_annualized")
    sticky = infl_struct.get("sticky_core_cpi")
    if pce is None:
        i_reg, i_tone = "数据待补", "neutral"
    elif pce >= 3.0 or (pce3 is not None and pce3 >= 3.2):
        i_reg, i_tone = "高于目标且粘性偏强", "danger"
    elif pce >= 2.3:
        i_reg, i_tone = "缓慢回落（略高于 2%）", "warning"
    else:
        i_reg, i_tone = "接近 2% 政策目标", "ok"

    # 3. Policy Stance (Taylor Rule)
    t_gap = taylor.get("policy_gap_bp")
    t_stance = taylor.get("stance_label", "数据不足")
    t_tone = (
        "neutral" if t_gap is None else ("warning" if t_gap >= 75 else ("ok" if abs(t_gap) < 75 else "info"))
    )

    # 4. Labor Slack & Beveridge
    vu = labor_slack.get("vu_ratio")
    u_gap = labor_slack.get("unemployment_gap")
    l_reg = labor_slack.get("tightness_label", "数据不足")
    l_tone = (
        "neutral"
        if vu is None
        else ("warning" if vu >= 1.4 else ("ok" if vu >= 0.9 else "danger"))
    )

    # 5. Liquidity, Term Premium & Credit
    hy_bp = (credit.get("spreads") or {}).get("hy", {}).get("current_bp")
    liq13 = liquidity.get("net_liquidity_change_13w")
    tp10 = term_premium.get("term_premium_10y")
    if hy_bp is not None and hy_bp >= 500:
        m_reg, m_tone = "信用承压", "danger"
    elif liq13 is not None and liq13 < -150:
        m_reg, m_tone = "流动性偏紧", "warning"
    else:
        m_reg, m_tone = "信用平稳", "ok"

    pillars = [
        _pillar(
            "growth",
            "增长与产出缺口",
            g_reg,
            g_tone,
            f"产出缺口 {_f(og, 2, '%', True)}",
            f"CFNAI 3M {_f(cfnai, 2, '', True)} · 工业产出 {_f(growth.get('indpro_yoy'), 1, '%')}",
            "若 CFNAI 跌破 −0.35 且产出缺口转负，则扩张判断削弱。",
            "growth",
        ),
        _pillar(
            "inflation",
            "通胀与粘性结构",
            i_reg,
            i_tone,
            f"核心 PCE {_f(pce, 2, '%')}（3M {_f(pce3, 2, '%')}）",
            f"粘性 CPI {_f(sticky, 2, '%')} · 核心服务 {_f(infl_struct.get('core_services_yoy'), 2, '%')} / 商品 {_f(infl_struct.get('core_goods_yoy'), 2, '%', True)}",
            "核对 3M/6M 年化是否持续低于 YoY，以及房租与核心服务同步降温。",
            "inflation",
        ),
        _pillar(
            "policy",
            "货币政策立场",
            t_stance,
            t_tone,
            f"泰勒缺口 {_f(t_gap, 0, ' bp', True)}",
            f"EFFR {_f(taylor.get('current_rate'), 2, '%')} vs 平衡规则 {_f(taylor.get('balanced_rate'), 2, '%')} · 实际利率 {_f(taylor.get('ex_post_real_rate'), 2, '%', True)}",
            "关注 2Y−EFFR 市场隐含路径与 FOMC 声明措辞变化是否收敛。",
            "policy",
        ),
        _pillar(
            "labor",
            "劳动力与贝弗里奇",
            l_reg,
            l_tone,
            f"V/U {_f(vu, 2)}x · 失业缺口 {_f(u_gap, 2, ' pp', True)}",
            f"主动离职率 {_f(labor_slack.get('quits_rate'), 1, '%')} · Sahm {_f(labor.get('sahm'), 2, ' pp')}",
            "若空缺继续回落同时失业率右移（脱离陡峭段），则软着陆逻辑转弱。",
            "growth",
        ),
        _pillar(
            "liquidity",
            "期限溢价与信用",
            m_reg,
            m_tone,
            f"10Y 溢价 {_f(tp10, 2, '%', True)}",
            f"13W 净流动性 {_f(liq13, 1, ' B', True)} · HY OAS {_f(hy_bp, 0, ' bp')}",
            "观察长端美债上行由期限溢价还是政策路径主导，并核对 HY OAS 分层。",
            "rates",
        ),
    ]

    spread_10y3m = next((s for s in curve.get("spreads", []) if s.get("name") == "10Y-3M"), {})
    lcl_scorecard = [
        {
            "stage": "leading",
            "label": "领先指标（Leading · 6–12M 前瞻）",
            "items": [
                {"name": "10Y−3M 期限利差", "value": _f(spread_10y3m.get("current"), 2, " pp", True), "meta": f"分位 P{_f(spread_10y3m.get('percentile'), 0)}", "as_of": spread_10y3m.get("as_of")},
                {"name": "新屋许可同比", "value": _f(growth.get("permits_yoy"), 1, "%", True), "meta": f"3M 均值 {_f(growth.get('permits_3m_avg'), 0)}k", "as_of": (growth.get("as_of") or {}).get("permits")},
                {"name": "初请失业金 4W", "value": _f((labor.get("claims_4wk") or 0) / 1000 if labor.get("claims_4wk") is not None else None, 0, "k"), "meta": f"续请 {_f((labor.get('continued_claims_4wk') or 0) / 1000 if labor.get('continued_claims_4wk') is not None else None, 0, 'k')}", "as_of": (labor.get("as_of") or {}).get("claims_4wk")},
                {"name": "高收益债 HY OAS", "value": _f(hy_bp, 0, " bp"), "meta": f"NFCI {_f(credit.get('nfci'), 2, '', True)}", "as_of": (credit.get("as_of") or {}).get("hy_oas")},
            ],
        },
        {
            "stage": "coincident",
            "label": "同步指标（Coincident · 当前实体脉冲）",
            "items": [
                {"name": "CFNAI 3M 均线", "value": _f(cfnai, 2, "", True), "meta": "0 为趋势中性", "as_of": (growth.get("as_of") or {}).get("cfnai_3m")},
                {"name": "工业产出同比", "value": _f(growth.get("indpro_yoy"), 2, "%", True), "meta": f"3M 年化 {_f(growth.get('indpro_3m_annualized'), 2, '%')}", "as_of": (growth.get("as_of") or {}).get("indpro_yoy")},
                {"name": "非农就业 3M 均值", "value": _f(labor.get("payroll_3m_avg"), 0, "k", True), "meta": f"6M 均值 {_f(labor.get('payroll_6m_avg'), 0, 'k', True)}", "as_of": (labor.get("as_of") or {}).get("payroll_3m_avg")},
                {"name": "CBO 产出缺口", "value": _f(og, 2, "%", True), "meta": f"GDP 同比 {_f(output_gap.get('real_gdp_yoy'), 2, '%')}", "as_of": output_gap.get("as_of")},
            ],
        },
        {
            "stage": "lagging",
            "label": "滞后指标（Lagging · 周期确认与黏性）",
            "items": [
                {"name": "失业率 / 缺口", "value": _f(labor.get("unrate"), 1, "%"), "meta": f"较 NAIRU {_f(u_gap, 2, ' pp', True)}", "as_of": (labor.get("as_of") or {}).get("unrate")},
                {"name": "核心服务通胀", "value": _f(infl_struct.get("core_services_yoy"), 2, "%"), "meta": f"粘性 CPI {_f(sticky, 2, '%')}", "as_of": (infl_struct.get("as_of") or {}).get("core_services_yoy")},
                {"name": "私营时薪同比", "value": _f(labor.get("wage_yoy"), 2, "%"), "meta": f"实际薪资 {_f(labor.get('real_wage_yoy'), 2, ' pp', True)}", "as_of": (labor.get("as_of") or {}).get("wage_yoy")},
                {"name": "实际政策利率", "value": _f(taylor.get("ex_post_real_rate"), 2, "%", True), "meta": f"规则缺口 {_f(t_gap, 0, ' bp', True)}", "as_of": taylor.get("current_rate_as_of")},
            ],
        },
    ]

    return {
        "pillars": pillars,
        "lcl_scorecard": lcl_scorecard,
        "note": "五维宏观框架与领先-同步-滞后（LCL）传导表完全基于公开官方数据与透明规则映射，不构造黑箱综合得分。",
    }
