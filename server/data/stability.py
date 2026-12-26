"""Fed FSR Financial Stability Vulnerability Monitor & Growth-at-Risk (GaR) Engine.

Follows the Federal Reserve Financial Stability Report (4 structural vulnerabilities),
IMF Global Financial Stability Map (historical percentile heatmap without opaque
composite scores), and Adrian, Boyarchenko & Giannone (AER 2019) Growth-at-Risk
conditional quantile distribution — implemented in fast, zero-dependency NumPy.
"""

from __future__ import annotations

import asyncio
import logging
import math
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np

from server.config import CACHE_DIR, CREDIT_SERIES
from server.data import fred, macro_theory, official
from server.data.cache import shared_cache

logger = logging.getLogger(__name__)
cache = shared_cache(CACHE_DIR)
ET = ZoneInfo("America/New_York")

STABILITY_CACHE_KEY = "stability:overview:v2"
STABILITY_TTL = 1800

PILLARS = (
    ("valuations", "资产估值脆弱性", "衡量股债房估值与风险溢价压缩程度（溢价越薄、受冲击时重定价越剧烈）"),
    ("borrowing", "企业与家庭借贷", "衡量非金融部门偿债负担、信用违约与银行信贷收紧周期"),
    ("leverage", "金融部门杠杆与压力", "交叉监测芝加哥联储 NFCI 分项、圣路易斯 STLFSI4 与 OFR 日频压力拆解"),
    ("funding", "融资与流动性脆弱性", "追踪货币基金规模、逆回购缓冲消耗、准备金占比与短端融资利差"),
)


def _quarter_of(day: str) -> str | None:
    try:
        y = int(day[:4])
        m = int(day[5:7])
        q = (m - 1) // 3 + 1
        return f"{y}Q{q}"
    except (TypeError, ValueError):
        return None


def _to_quarterly_end(points: list[dict[str, Any]]) -> dict[str, float]:
    out: dict[str, float] = {}
    for p in points:
        q = _quarter_of(str(p.get("d") or ""))
        v = p.get("v")
        if q and v is not None and math.isfinite(float(v)):
            out[q] = float(v)
    return out


def _vuln_percentile(hist: list[float], val: float | None, *, higher_is_riskier: bool) -> float | None:
    if val is None or len(hist) < 8:
        return None
    if higher_is_riskier:
        rank = sum(1 for x in hist if x <= val) / len(hist)
    else:
        rank = sum(1 for x in hist if x >= val) / len(hist)
    return round(rank * 100.0, 1)


def _quantile_reg_irls(X: np.ndarray, y: np.ndarray, tau: float, iters: int = 45) -> np.ndarray:
    """Fast pure-NumPy IRLS quantile regression minimizing pinball loss rho_tau(y - Xb)."""
    eps = 1e-4
    # Start from OLS estimate
    beta, *_ = np.linalg.lstsq(X, y, rcond=None)
    for _ in range(iters):
        resid = y - X @ beta
        # Asymmetric weights implementing pinball subgradient via smoothed L1 IRLS
        abs_r = np.maximum(np.abs(resid), eps)
        w = np.where(resid >= 0.0, tau, 1.0 - tau) / abs_r
        Xw = X * w[:, None]
        lhs = Xw.T @ X + 1e-6 * np.eye(X.shape[1])
        rhs = Xw.T @ y
        try:
            next_beta = np.linalg.solve(lhs, rhs)
        except np.linalg.LinAlgError:
            break
        if np.max(np.abs(next_beta - beta)) < 1e-5:
            beta = next_beta
            break
        beta = next_beta
    return beta


def growth_at_risk(gdpc1: list[dict[str, Any]], nfci: list[dict[str, Any]]) -> dict[str, Any]:
    """Adrian, Boyarchenko & Giannone (AER 2019) 4Q-ahead conditional GDP growth quantiles."""
    gdp_yoy = macro_theory._yoy_simple(gdpc1, 4)
    gdp_q = _to_quarterly_end(gdp_yoy)
    nfci_q = _to_quarterly_end(nfci)
    quarters = sorted(set(gdp_q) & set(nfci_q))
    if len(quarters) < 28:
        return {"available": False, "note": "共同季度样本不足，无法拟合 Growth-at-Risk 分位数回归。"}

    def _shift_q(q_str: str, step: int) -> str:
        y = int(q_str[:4])
        q = int(q_str[5])
        idx = y * 4 + (q - 1) + step
        return f"{idx // 4}Q{idx % 4 + 1}"

    obs_q: list[str] = []
    x_nfci: list[float] = []
    x_gdp: list[float] = []
    y_fwd4: list[float] = []
    for q in quarters:
        q_fwd = _shift_q(q, 4)
        if q_fwd in gdp_q:
            obs_q.append(q)
            x_nfci.append(nfci_q[q])
            x_gdp.append(gdp_q[q])
            y_fwd4.append(gdp_q[q_fwd])

    if len(obs_q) < 24:
        return {"available": False, "note": "前瞻 4 季度对齐样本不足。"}

    X = np.column_stack([np.ones(len(obs_q)), np.array(x_nfci), np.array(x_gdp)])
    y = np.array(y_fwd4)
    taus = (0.05, 0.25, 0.50, 0.75, 0.95)
    betas: dict[float, np.ndarray] = {}
    for tau in taus:
        betas[tau] = _quantile_reg_irls(X, y, tau)

    # Evaluate across all quarters (including most recent 4 quarters where realized y_{t+4} is not yet observed)
    latest_q = quarters[-1]
    cur_vec = np.array([1.0, nfci_q[latest_q], gdp_q[latest_q]])
    stress_vec = np.array([1.0, nfci_q[latest_q] + 1.0, gdp_q[latest_q]])

    def _predict_ordered(vec: np.ndarray) -> dict[str, float]:
        raw = [float(vec @ betas[t]) for t in taus]
        # Rearrangement (Chernozhukov et al. 2010) guarantees non-crossing quantiles
        ordered = sorted(raw)
        return {
            "q05": round(ordered[0], 2),
            "q25": round(ordered[1], 2),
            "q50": round(ordered[2], 2),
            "q75": round(ordered[3], 2),
            "q95": round(ordered[4], 2),
        }

    current_dist = _predict_ordered(cur_vec)
    stress_dist = _predict_ordered(stress_vec)

    fan_quarters = quarters[-40:]
    fan_series = []
    for q in fan_quarters:
        vec = np.array([1.0, nfci_q[q], gdp_q[q]])
        dist = _predict_ordered(vec)
        q_fwd = _shift_q(q, 4)
        fan_series.append(
            {
                "q": q,
                "nfci": round(nfci_q[q], 2),
                "realized_fwd4": round(gdp_q[q_fwd], 2) if q_fwd in gdp_q else None,
                **dist,
            }
        )

    coeff_table = [
        {
            "tau": f"{int(tau * 100)}%",
            "intercept": round(float(betas[tau][0]), 3),
            "beta_nfci": round(float(betas[tau][1]), 3),
            "gamma_gdp": round(float(betas[tau][2]), 3),
        }
        for tau in taus
    ]

    return {
        "available": True,
        "as_of_quarter": latest_q,
        "sample_start": obs_q[0],
        "sample_end": obs_q[-1],
        "observations": len(obs_q),
        "current_nfci": round(nfci_q[latest_q], 2),
        "current_gdp_yoy": round(gdp_q[latest_q], 2),
        "current": current_dist,
        "stress_plus_1sd_nfci": {
            "nfci": round(nfci_q[latest_q] + 1.0, 2),
            **stress_dist,
            "q05_shift": round(stress_dist["q05"] - current_dist["q05"], 2),
            "q50_shift": round(stress_dist["q50"] - current_dist["q50"], 2),
        },
        "coefficients": coeff_table,
        "series": fan_series,
        "note": (
            f"条件分位数估计（非点预测）：基于 {obs_q[0]}–{obs_q[-1]} 共 {len(obs_q)} 季度样本，"
            "按 Adrian, Boyarchenko & Giannone (AER 2019) 方程 Q_τ(Δy_{t+4}) = α_τ + β_τ·NFCI_t + γ_τ·Δy_t 拟合。"
            "实证核心特征为金融条件收紧主要向下拉低 5% 左尾增速，而中位数变化相对温和。"
        ),
    }


STABILITY_FRED_SERIES: tuple[tuple[str, int], ...] = (
    (CREDIT_SERIES["hy"], 20),
    (CREDIT_SERIES["ig"], 20),
    ("CSUSHPINSA", 20),
    ("DFII10", 20),
    ("TDSP", 20),
    ("HDTGPDUSQ163N", 20),
    ("DRCCLACBS", 20),
    ("BCNSDODNS", 20),
    ("DRTSCILM", 20),
    ("NFCI", 25),
    ("NFCILEVERAGE", 20),
    ("NFCIRISK", 20),
    ("STLFSI4", 20),
    ("MMMFFAQ027S", 20),
    ("RRPONTSYD", 12),
    ("SOFR", 10),
    ("IORB", 10),
    ("WRBWFRBL", 15),
    ("WALCL", 15),
    ("GDPC1", 25),
)


def _spread_bp(a: list[dict[str, Any]], b: list[dict[str, Any]]) -> list[dict[str, Any]]:
    b_map = {p["d"]: p["v"] for p in b if p.get("v") is not None}
    return [
        {"d": p["d"], "v": round((p["v"] - b_map[p["d"]]) * 100.0, 1)}
        for p in a
        if p.get("v") is not None and p["d"] in b_map
    ]


def _ratio_pct(num: list[dict[str, Any]], den: list[dict[str, Any]]) -> list[dict[str, Any]]:
    d_map = {p["d"]: p["v"] for p in den if p.get("v") not in (None, 0)}
    return [
        {"d": p["d"], "v": round(p["v"] / d_map[p["d"]] * 100.0, 2)}
        for p in num
        if p.get("v") is not None and p["d"] in d_map
    ]


def _scale(points: list[dict[str, Any]], factor: float, digits: int = 2) -> list[dict[str, Any]]:
    return [
        {"d": p["d"], "v": round(p["v"] * factor, digits)}
        for p in points
        if p.get("v") is not None
    ]


def _vuln_tone(pct: float | None) -> str:
    if pct is None:
        return "neutral"
    if pct >= 80:
        return "danger"
    if pct >= 60:
        return "warning"
    return "ok"


def build_stability_payload(
    raw: dict[str, list[dict[str, Any]]],
    ofr: dict[str, Any],
    ebp: dict[str, Any],
) -> dict[str, Any]:
    """Assemble the 4-pillar Fed FSR heatmap, official stress feeds, and Growth-at-Risk."""
    hy_bp = _scale(raw.get(CREDIT_SERIES["hy"], []), 100.0, 0)
    ig_bp = _scale(raw.get(CREDIT_SERIES["ig"], []), 100.0, 0)
    home_yoy = macro_theory._yoy_simple(raw.get("CSUSHPINSA", []), 12)
    corp_yoy = macro_theory._yoy_simple(raw.get("BCNSDODNS", []), 4)
    mmf_tn = _scale(raw.get("MMMFFAQ027S", []), 1e-6, 2)
    sofr_iorb = _spread_bp(raw.get("SOFR", []), raw.get("IORB", []))
    res_share = _ratio_pct(raw.get("WRBWFRBL", []), raw.get("WALCL", []))
    ebp_pts = [{"d": r["d"], "v": r["ebp"]} for r in (ebp.get("series") or []) if r.get("ebp") is not None]
    ofr_pts = [{"d": r["d"], "v": r["v"]} for r in (ofr.get("series") or []) if r.get("v") is not None]

    specs: list[dict[str, Any]] = [
        # 1. Asset Valuations
        {"id": "hy_oas", "pillar": "valuations", "label": "高收益债 HY OAS", "unit": "bp", "digits": 0, "freq": "日频", "lag": "T+1", "source": "ICE BofA / FRED", "series_id": CREDIT_SERIES["hy"], "higher_is_riskier": False, "pts": hy_bp, "direction_note": "利差越窄代表风险溢价越薄、估值脆弱性越高"},
        {"id": "ig_oas", "pillar": "valuations", "label": "投资级债 IG OAS", "unit": "bp", "digits": 0, "freq": "日频", "lag": "T+1", "source": "ICE BofA / FRED", "series_id": CREDIT_SERIES["ig"], "higher_is_riskier": False, "pts": ig_bp, "direction_note": "利差越窄代表风险补偿越低"},
        {"id": "fed_ebp", "pillar": "valuations", "label": "超额债券溢价 EBP", "unit": "pp", "digits": 2, "freq": "月频", "lag": "滞后约 3 周", "source": "Fed Board", "series_id": None, "higher_is_riskier": False, "pts": ebp_pts, "direction_note": "负值越深代表信贷定价越乐观，骤升则反映信用紧缩"},
        {"id": "home_yoy", "pillar": "valuations", "label": "Case-Shiller 房价同比", "unit": "%", "digits": 1, "freq": "月频", "lag": "滞后 2 个月", "source": "S&P / FRED", "series_id": "CSUSHPINSA", "higher_is_riskier": True, "pts": home_yoy, "direction_note": "房价高增速累积居民资产估值敏感度"},
        {"id": "real10", "pillar": "valuations", "label": "10Y TIPS 实际利率", "unit": "%", "digits": 2, "freq": "日频", "lag": "T+1", "source": "Fed / FRED", "series_id": "DFII10", "higher_is_riskier": True, "pts": raw.get("DFII10", []), "direction_note": "高实际无风险利率提高长久期资产估值与再融资压力"},
        # 2. Nonfinancial Borrowing
        {"id": "tdsp", "pillar": "borrowing", "label": "家庭偿债比率 TDSP", "unit": "%", "digits": 2, "freq": "季频", "lag": "滞后 1 季度", "source": "Fed Board / FRED", "series_id": "TDSP", "higher_is_riskier": True, "pts": raw.get("TDSP", []), "direction_note": "占可支配收入比重越高，居民现金流缓冲越薄"},
        {"id": "hh_debt_gdp", "pillar": "borrowing", "label": "家庭债务 / GDP", "unit": "%", "digits": 1, "freq": "季频", "lag": "滞后 1–2 季度", "source": "BIS / FRED", "series_id": "HDTGPDUSQ163N", "higher_is_riskier": True, "pts": raw.get("HDTGPDUSQ163N", []), "direction_note": "居民部门存量杠杆水平"},
        {"id": "cc_delinq", "pillar": "borrowing", "label": "商业银行信用卡违约率", "unit": "%", "digits": 2, "freq": "季频", "lag": "滞后 1 季度", "source": "Fed Board / FRED", "series_id": "DRCCLACBS", "higher_is_riskier": True, "pts": raw.get("DRCCLACBS", []), "direction_note": "消费信贷逾期率上升反映居民尾部承压"},
        {"id": "corp_debt_yoy", "pillar": "borrowing", "label": "非金融企业债务同比", "unit": "%", "digits": 1, "freq": "季频", "lag": "滞后 1 季度", "source": "Fed Z.1 / FRED", "series_id": "BCNSDODNS", "higher_is_riskier": True, "pts": corp_yoy, "direction_note": "企业加杠杆速度"},
        {"id": "sloos", "pillar": "borrowing", "label": "银行 C&I 贷款收紧标准", "unit": "%", "digits": 1, "freq": "季频", "lag": "季初调查", "source": "Fed SLOOS", "series_id": "DRTSCILM", "higher_is_riskier": True, "pts": raw.get("DRTSCILM", []), "direction_note": "正值越高代表银行信贷供给收缩越强（领先信用周期 2–4Q）"},
        # 3. Financial-Sector Leverage & Stress
        {"id": "ofr_fsi", "pillar": "leverage", "label": "OFR 金融压力指数", "unit": "", "digits": 2, "freq": "日频", "lag": "T+2", "source": "OFR", "series_id": None, "higher_is_riskier": True, "pts": ofr_pts, "direction_note": "0 以上代表高于历史均值的系统性压力"},
        {"id": "stlfsi4", "pillar": "leverage", "label": "圣路易斯金融压力 STLFSI4", "unit": "", "digits": 2, "freq": "周频", "lag": "周度发布", "source": "St. Louis Fed", "series_id": "STLFSI4", "higher_is_riskier": True, "pts": raw.get("STLFSI4", []), "direction_note": "与 OFR FSI 交叉验证市场压力"},
        {"id": "nfci_lev", "pillar": "leverage", "label": "NFCI 金融杠杆分项", "unit": "", "digits": 2, "freq": "周频", "lag": "周度发布", "source": "Chicago Fed", "series_id": "NFCILEVERAGE", "higher_is_riskier": True, "pts": raw.get("NFCILEVERAGE", []), "direction_note": "反映非银与金融中介去杠杆/融资约束"},
        {"id": "nfci_risk", "pillar": "leverage", "label": "NFCI 风险与波动分项", "unit": "", "digits": 2, "freq": "周频", "lag": "周度发布", "source": "Chicago Fed", "series_id": "NFCIRISK", "higher_is_riskier": True, "pts": raw.get("NFCIRISK", []), "direction_note": "反映资产价格波动与风险偏好收缩"},
        # 4. Funding & Liquidity Risks
        {"id": "mmf_assets", "pillar": "funding", "label": "货币市场基金规模", "unit": "T$", "digits": 2, "freq": "季频", "lag": "滞后 1 季度", "source": "Fed Z.1 / FRED", "series_id": "MMMFFAQ027S", "higher_is_riskier": True, "pts": mmf_tn, "direction_note": "易赎回短期负债体量扩张提高融资链条敏感度"},
        {"id": "rrp_buffer", "pillar": "funding", "label": "隔夜逆回购 RRP 缓冲", "unit": "B$", "digits": 0, "freq": "日频", "lag": "T+1", "source": "NY Fed / FRED", "series_id": "RRPONTSYD", "higher_is_riskier": False, "pts": raw.get("RRPONTSYD", []), "direction_note": "RRP 越低代表吸收 QT 冲击的冗余流动性缓冲越薄"},
        {"id": "sofr_iorb", "pillar": "funding", "label": "SOFR − IORB 融资利差", "unit": "bp", "digits": 1, "freq": "日频", "lag": "T+1", "source": "NY Fed / FRED", "series_id": None, "higher_is_riskier": True, "pts": sofr_iorb, "direction_note": "持续走阔并高于 0 bp 提示银行准备金趋于稀缺"},
        {"id": "res_share", "pillar": "funding", "label": "银行准备金 / 联储资产", "unit": "%", "digits": 1, "freq": "周频", "lag": "周四公布", "source": "Fed H.4.1", "series_id": None, "higher_is_riskier": False, "pts": res_share, "direction_note": "占比下行提示准备金充裕度收窄"},
    ]

    all_quarters: set[str] = set()
    q_maps: dict[str, dict[str, float]] = {}
    for spec in specs:
        qm = _to_quarterly_end(spec["pts"])
        q_maps[spec["id"]] = qm
        all_quarters.update(qm.keys())
    quarters = sorted(all_quarters)[-12:]

    rows: list[dict[str, Any]] = []
    pillar_buckets: dict[str, list[dict[str, Any]]] = {k: [] for k, _, _ in PILLARS}
    for spec in specs:
        pts = spec["pts"]
        hist_vals = [float(p["v"]) for p in pts if p.get("v") is not None]
        latest = pts[-1] if pts else None
        latest_val = round(float(latest["v"]), spec["digits"]) if latest else None
        latest_pct = _vuln_percentile(hist_vals, latest_val, higher_is_riskier=spec["higher_is_riskier"])
        qm = q_maps[spec["id"]]
        q_cells = []
        for q in quarters:
            val = qm.get(q)
            q_cells.append(
                {
                    "q": q,
                    "v": round(val, spec["digits"]) if val is not None else None,
                    "pct": _vuln_percentile(hist_vals, val, higher_is_riskier=spec["higher_is_riskier"]),
                }
            )
        # Keep concise trailing history for inline drill-down drawer
        tail = pts[-120:] if len(pts) > 120 else pts
        row = {
            "id": spec["id"],
            "pillar": spec["pillar"],
            "label": spec["label"],
            "unit": spec["unit"],
            "digits": spec["digits"],
            "freq": spec["freq"],
            "lag": spec["lag"],
            "source": spec["source"],
            "series_id": spec["series_id"],
            "higher_is_riskier": spec["higher_is_riskier"],
            "direction_note": spec["direction_note"],
            "latest_value": latest_val,
            "latest_pct": latest_pct,
            "tone": _vuln_tone(latest_pct),
            "as_of": latest["d"] if latest else None,
            "quarters": q_cells,
            "history": [{"d": p["d"], "v": round(float(p["v"]), spec["digits"])} for p in tail],
        }
        rows.append(row)
        pillar_buckets[spec["pillar"]].append(row)

    pillar_cards = []
    for key, title, desc in PILLARS:
        items = pillar_buckets[key]
        valid = [r for r in items if r["latest_pct"] is not None]
        elevated = [r for r in valid if r["latest_pct"] >= 75]
        peak = max(valid, key=lambda r: r["latest_pct"]) if valid else None
        tone = "danger" if len(elevated) >= 2 else ("warning" if len(elevated) == 1 else "ok")
        status = f"{len(elevated)}/{len(valid)} 项处于历史高分位（≥P75）" if valid else "样本待补充"
        pillar_cards.append(
            {
                "id": key,
                "title": title,
                "desc": desc,
                "tone": tone,
                "status": status,
                "elevated_count": len(elevated),
                "total_count": len(valid),
                "watch_item": f"{peak['label']} · P{peak['latest_pct']:.0f}" if peak else "—",
            }
        )

    gar = growth_at_risk(raw.get("GDPC1", []), raw.get("NFCI", []))

    return {
        "as_of": datetime.now(ET).strftime("%Y-%m-%d"),
        "disclaimer": "本页参照美联储《金融稳定报告》（FSR）与 IMF GFSR 框架，衡量四类结构性脆弱性（冲击放大机制），不衡量冲击何时发生；各分项保持独立历史分位，不合成综合打分。",
        "pillars": pillar_cards,
        "quarters": quarters,
        "heatmap": rows,
        "ofr_fsi": ofr,
        "fed_ebp": ebp,
        "growth_at_risk": gar,
    }


async def overview() -> dict[str, Any]:
    async def factory() -> dict[str, Any]:
        sem = asyncio.Semaphore(5)

        async def fetch_fred(sid: str, years: int) -> tuple[str, list[dict[str, Any]]]:
            async with sem:
                try:
                    return sid, await fred.series_raw(sid, years=years)
                except Exception as exc:
                    fallback = fred.cached_series(sid, 12) or fred.cached_series(sid, 3)
                    if fallback:
                        return sid, fallback
                    logger.warning("stability FRED %s failed: %s", sid, exc)
                    return sid, []

        fred_task = asyncio.gather(*(fetch_fred(sid, yrs) for sid, yrs in STABILITY_FRED_SERIES))
        ofr_task = official.ofr_fsi(10)
        ebp_task = official.fed_ebp(15)
        fred_pairs, ofr, ebp = await asyncio.gather(fred_task, ofr_task, ebp_task)
        raw = dict(fred_pairs)

        # Gentle single retry pass for any series that hit a transient timeout on pass 1
        missing = [(sid, yrs) for sid, yrs in STABILITY_FRED_SERIES if not raw.get(sid)]
        if missing:
            retry_sem = asyncio.Semaphore(2)

            async def retry_one(sid: str, years: int) -> tuple[str, list[dict[str, Any]]]:
                async with retry_sem:
                    await asyncio.sleep(0.25)
                    try:
                        return sid, await fred.series_raw(sid, years=years)
                    except Exception:
                        return sid, []

            for sid, pts in await asyncio.gather(*(retry_one(s, y) for s, y in missing)):
                if pts:
                    raw[sid] = pts

        return build_stability_payload(raw, ofr, ebp)

    payload = await cache.get_swr(STABILITY_CACHE_KEY, STABILITY_TTL, factory, persist=True, max_stale=24 * 3600)
    # Never let a degraded snapshot stay marked fresh for 30 minutes
    missing_rows = sum(1 for r in (payload.get("heatmap") or []) if r.get("latest_value") is None)
    if missing_rows >= 2:
        cache.set(STABILITY_CACHE_KEY, payload, ttl=120, persist=True)
    return payload
