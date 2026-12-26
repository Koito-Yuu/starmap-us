"""Buy-Side Portfolio Risk, Factor Exposure & Supervisory Stress Scenarios (Pure NumPy).

Implements lightweight, zero-dependency institutional portfolio diagnostics:
- Probabilistic Sharpe Ratio (Bailey & Lopez de Prado 2014) accounting for skew & kurtosis
- RiskMetrics EWMA (lambda=0.94) conditional volatility vs full-sample volatility
- Ledoit-Wolf (2004) analytical shrinkage covariance (constant-correlation target)
- Liquid ETF 6-Factor Style Regression (Market, Size, Value-Growth, Momentum, Quality, Duration)
- Supervisory / Historical Stress Scenario Mapping (Fed CCAR Severely Adverse, 2022 Rate Shock, 2020 COVID, Stagflation)
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np

FACTOR_ETFS = ("SPY", "IWM", "IWD", "IWF", "MTUM", "QUAL", "TLT")


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def _r(val: float | None, digits: int = 2) -> float | None:
    if val is None:
        return None
    f = float(val)
    return round(f, digits) if math.isfinite(f) else None


def probabilistic_sharpe_ratio(daily_returns: list[float] | np.ndarray, rf_annual: float = 0.04) -> dict[str, Any]:
    """Bailey & Lopez de Prado (2014) PSR: probability that true Sharpe > 0 given skew & kurtosis."""
    arr = np.asarray(daily_returns, dtype=float)
    arr = arr[np.isfinite(arr)]
    n = len(arr)
    if n < 25:
        return {"available": False, "psr_pct": None, "skew": None, "excess_kurtosis": None}
    rf_d = rf_annual / 252.0
    ex = arr - rf_d
    sd = float(np.std(ex, ddof=1))
    if sd <= 1e-12:
        return {"available": False, "psr_pct": None, "skew": None, "excess_kurtosis": None}
    sr_daily = float(np.mean(ex)) / sd
    z = (ex - float(np.mean(ex))) / sd
    skew = float(np.mean(z ** 3))
    kurt = float(np.mean(z ** 4))
    excess_kurt = kurt - 3.0
    denom_sq = 1.0 - skew * sr_daily + ((kurt - 1.0) / 4.0) * (sr_daily ** 2)
    if denom_sq <= 1e-9:
        psr = 100.0 if sr_daily > 0 else 0.0
    else:
        z_stat = (sr_daily * math.sqrt(n - 1)) / math.sqrt(denom_sq)
        psr = _norm_cdf(z_stat) * 100.0
    return {
        "available": True,
        "psr_pct": _r(psr, 1),
        "skew": _r(skew, 2),
        "excess_kurtosis": _r(excess_kurt, 2),
    }


def ewma_volatility(daily_returns: list[float] | np.ndarray, lam: float = 0.94) -> float | None:
    """RiskMetrics EWMA annualized volatility (%)."""
    arr = np.asarray(daily_returns, dtype=float)
    arr = arr[np.isfinite(arr)]
    if len(arr) < 15:
        return None
    var = float(np.var(arr[: min(20, len(arr))], ddof=1))
    for r in arr:
        var = lam * var + (1.0 - lam) * (float(r) ** 2)
    return _r(math.sqrt(max(var, 0.0) * 252.0) * 100.0, 2)


def ledoit_wolf_risk(returns_df_values: np.ndarray, weights: np.ndarray) -> dict[str, Any]:
    """Ledoit-Wolf (2004) analytical shrinkage toward diagonal variance target."""
    X = np.asarray(returns_df_values, dtype=float)
    w = np.asarray(weights, dtype=float)
    if X.ndim != 2 or X.shape[0] < 20 or X.shape[1] < 2:
        return {"available": False, "lw_vol_pct": None, "shrinkage": None}
    t, p = X.shape
    Xc = X - np.mean(X, axis=0, keepdims=True)
    S = (Xc.T @ Xc) / t
    # Shrinkage target F = scaled identity (Ledoit-Wolf 2004 well-conditioned target)
    mu = float(np.trace(S)) / p
    F = mu * np.eye(p)
    delta2 = float(np.sum((S - F) ** 2))
    # Estimate pi = sum_ij AsyVar(sqrt(t) * s_ij)
    X2 = Xc ** 2
    phi_mat = (X2.T @ X2) / t - S ** 2
    phi = float(np.sum(phi_mat))
    shrinkage = max(0.0, min(1.0, (phi / t) / delta2)) if delta2 > 1e-16 else 0.0
    cov_lw = shrinkage * F + (1.0 - shrinkage) * S
    var_lw = float(w @ cov_lw @ w)
    var_sample = float(w @ S @ w)
    vol_lw = math.sqrt(max(var_lw, 0.0) * 252.0) * 100.0
    vol_sample = math.sqrt(max(var_sample, 0.0) * 252.0) * 100.0
    return {
        "available": True,
        "lw_vol_pct": _r(vol_lw, 2),
        "sample_vol_pct": _r(vol_sample, 2),
        "shrinkage": _r(shrinkage, 2),
    }


def _bar_returns(bars: list[dict[str, Any]]) -> dict[str, float]:
    clean = [
        (str(b["t"])[:10], float(b["c"]))
        for b in (bars or [])
        if b.get("t") and b.get("c") is not None and float(b["c"]) > 0
    ]
    out: dict[str, float] = {}
    for i in range(1, len(clean)):
        prev_c = clean[i - 1][1]
        if prev_c > 0:
            out[clean[i][0]] = clean[i][1] / prev_c - 1.0
    return out


def etf_factor_regression(
    port_dates: list[str],
    port_returns: list[float],
    factor_bars: dict[str, list[dict[str, Any]]],
    rf_annual: float = 0.04,
) -> dict[str, Any]:
    """Multi-factor ETF style regression (Market, Size, Value-Growth, Momentum, Quality, Duration)."""
    p_map = {str(d)[:10]: float(r) for d, r in zip(port_dates, port_returns) if math.isfinite(float(r))}
    f_rets = {sym: _bar_returns(factor_bars.get(sym) or []) for sym in FACTOR_ETFS}
    if len(p_map) < 35 or len(f_rets.get("SPY") or {}) < 35:
        return {"available": False, "factors": [], "scenarios": []}

    # Build available factor columns gracefully (require SPY at minimum)
    rf_d = rf_annual / 252.0
    factor_specs: list[tuple[str, str, dict[str, float]]] = [
        ("mkt", "市场因子 (SPY)", f_rets["SPY"]),
    ]

    def _diff_map(a: dict[str, float], b: dict[str, float]) -> dict[str, float]:
        return {d: a[d] - b[d] for d in a if d in b}

    if len(f_rets["IWM"]) >= 35:
        factor_specs.append(("size", "小盘规模 (IWM−SPY)", _diff_map(f_rets["IWM"], f_rets["SPY"])))
    if len(f_rets["IWD"]) >= 35 and len(f_rets["IWF"]) >= 35:
        factor_specs.append(("value", "价值风格 (IWD−IWF)", _diff_map(f_rets["IWD"], f_rets["IWF"])))
    if len(f_rets["MTUM"]) >= 35:
        factor_specs.append(("mom", "动量风格 (MTUM−SPY)", _diff_map(f_rets["MTUM"], f_rets["SPY"])))
    if len(f_rets["QUAL"]) >= 35:
        factor_specs.append(("qual", "质量风格 (QUAL−SPY)", _diff_map(f_rets["QUAL"], f_rets["SPY"])))
    if len(f_rets["TLT"]) >= 35:
        factor_specs.append(("rate", "长债久期 (TLT)", f_rets["TLT"]))

    common = set(p_map.keys())
    for _, _, fmap in factor_specs:
        common &= set(fmap.keys())
    dates = sorted(common)
    n = len(dates)
    k = len(factor_specs)
    if n < max(35, k + 15):
        return {"available": False, "factors": [], "scenarios": []}

    y = np.array([p_map[d] - rf_d for d in dates], dtype=float)
    cols = [np.ones(n, dtype=float)]
    for key, _, fmap in factor_specs:
        if key == "mkt":
            cols.append(np.array([fmap[d] - rf_d for d in dates], dtype=float))
        else:
            cols.append(np.array([fmap[d] for d in dates], dtype=float))
    X = np.column_stack(cols)

    # OLS with standard errors & t-statistics
    xtx = X.T @ X + 1e-10 * np.eye(X.shape[1])
    betas = np.linalg.solve(xtx, X.T @ y)
    fitted = X @ betas
    resid = y - fitted
    ss_res = float(np.sum(resid ** 2))
    ss_tot = float(np.sum((y - np.mean(y)) ** 2))
    r2 = max(0.0, min(1.0, 1.0 - ss_res / ss_tot)) if ss_tot > 1e-12 else 0.0
    dof = max(1, n - X.shape[1])
    s2 = ss_res / dof
    cov_b = s2 * np.linalg.inv(xtx)
    se = np.sqrt(np.maximum(np.diag(cov_b), 1e-16))
    t_stats = betas / se

    alpha_ann = float(betas[0]) * 252.0 * 100.0
    idio_vol = float(np.std(resid, ddof=1) * math.sqrt(252.0) * 100.0)
    beta_map: dict[str, float] = {}
    factors_out: list[dict[str, Any]] = []
    for idx, (key, label, _) in enumerate(factor_specs, start=1):
        b = float(betas[idx])
        beta_map[key] = b
        factors_out.append(
            {
                "key": key,
                "label": label,
                "beta": _r(b, 2),
                "t_stat": _r(float(t_stats[idx]), 2),
                "significant": abs(float(t_stats[idx])) >= 1.96,
            }
        )

    scenarios = fed_stress_scenarios(
        beta_mkt=beta_map.get("mkt", 1.0),
        beta_rate=beta_map.get("rate", 0.0),
        beta_val=beta_map.get("value", 0.0),
        beta_size=beta_map.get("size", 0.0),
    )

    return {
        "available": True,
        "observations": n,
        "alpha_ann_pct": _r(alpha_ann, 2),
        "alpha_t_stat": _r(float(t_stats[0]), 2),
        "r_squared": _r(r2 * 100.0, 1),
        "systematic_pct": _r(r2 * 100.0, 1),
        "idiosyncratic_pct": _r((1.0 - r2) * 100.0, 1),
        "idio_vol_pct": _r(idio_vol, 2),
        "factors": factors_out,
        "scenarios": scenarios,
        "note": "基于流动风格 ETF（SPY / IWM / IWD−IWF / MTUM / QUAL / TLT）日收益率 OLS 回归，拆解系统性风格暴露与特质风险占比。",
    }


def fed_stress_scenarios(
    *,
    beta_mkt: float,
    beta_rate: float = 0.0,
    beta_val: float = 0.0,
    beta_size: float = 0.0,
) -> list[dict[str, Any]]:
    """Linear factor-beta stress mapping onto supervisory & historical crisis regimes."""
    templates = [
        (
            "ccar_severe",
            "美联储 CCAR 严重不利情景",
            "标普 −50% · 长债避险 +18% · 风格价值 −5% / 小盘 −8%",
            -50.0, 18.0, -5.0, -8.0,
        ),
        (
            "rate_shock_2022",
            "2022 激进加息与长久期回撤",
            "标普 −22% · 长债 −28% · 价值跑赢成长 +14% · 小盘 −3%",
            -22.0, -28.0, 14.0, -3.0,
        ),
        (
            "covid_2020",
            "2020 流动性休克（熔断窗口）",
            "标普 −34% · 长债 +15% · 价值 −10% · 小盘 −7%",
            -34.0, 15.0, -10.0, -7.0,
        ),
        (
            "stagflation",
            "滞胀冲击（利率 +150bp + 盈利下修）",
            "标普 −18% · 长债 −16% · 价值 +6% · 小盘 −4%",
            -18.0, -16.0, 6.0, -4.0,
        ),
    ]
    out: list[dict[str, Any]] = []
    for key, name, desc, mkt_s, rate_s, val_s, size_s in templates:
        eq_part = beta_mkt * mkt_s
        rt_part = beta_rate * rate_s
        st_part = beta_val * val_s + beta_size * size_s
        total = max(-95.0, eq_part + rt_part + st_part)
        out.append(
            {
                "key": key,
                "name": name,
                "shock_desc": desc,
                "est_impact_pct": _r(total, 1),
                "equity_part": _r(eq_part, 1),
                "rate_part": _r(rt_part, 1),
                "style_part": _r(st_part, 1),
            }
        )
    return out
