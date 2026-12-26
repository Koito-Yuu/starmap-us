from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = BASE_DIR / "web"
CACHE_DIR = Path(os.getenv("US_CACHE_DIR", str(BASE_DIR / ".cache")))
CACHE_DIR.mkdir(parents=True, exist_ok=True)

SEC_CONTACT = os.getenv(
    "SEC_CONTACT", "Starmap US Equity Research (contact: zhengriya@gmail.com)"
)

BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

EASTMONEY_HEADERS = {
    "User-Agent": BROWSER_UA,
    "Referer": "https://quote.eastmoney.com/",
    "Accept": "*/*",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
}
NASDAQ_HEADERS = {
    "User-Agent": BROWSER_UA,
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Origin": "https://www.nasdaq.com",
    "Referer": "https://www.nasdaq.com/",
}
SEC_HEADERS = {
    "User-Agent": SEC_CONTACT,
    "Accept": "application/json",
    "Accept-Encoding": "gzip, deflate",
}
FRED_HEADERS = {"User-Agent": "StarmapResearch/1.0"}
FRED_SOURCE_METADATA = {
    "name": "FRED",
    "publisher": "Federal Reserve Bank of St. Louis",
    "url": "https://fred.stlouisfed.org/",
}
FRED_TTL_BY_FREQ = {
    # 宏观发布对时效敏感：日频/月频 30 分钟，周频/季频 1 小时，年频 24 小时。
    "d": 30 * 60,
    "w": 60 * 60,
    "m": 30 * 60,
    "q": 60 * 60,
    "a": 24 * 3600,
}

HTTP_TIMEOUT = 24.0
HTTP_RETRIES = 2

US_MARKETS = (105, 106, 107)
# Fixed cohort, verified against https://www.sec.gov/files/company_tickers.json
MAG7_CIK = {
    "AAPL": "0000320193", "MSFT": "0000789019", "NVDA": "0001045810",
    "AMZN": "0001018724", "GOOGL": "0001652044", "META": "0001326801",
    "TSLA": "0001318605",
}
MAG7 = tuple(MAG7_CIK)
CREDIT_SERIES = {
    "ig": "BAMLC0A0CM",
    "hy": "BAMLH0A0HYM2",
    "bb": "BAMLH0A1HYBB",
    "b": "BAMLH0A2HYB",
    "ccc": "BAMLH0A3HYC",
}
MARKET_NAMES = {105: "NASDAQ", 106: "NYSE", 107: "AMEX"}
MARKET_SUFFIX = {105: "O", 106: "N", 107: "A"}

SECTOR_ETFS = [
    {"symbol": "XLK", "secid": "107.XLK", "name": "信息技术"},
    {"symbol": "XLC", "secid": "107.XLC", "name": "通讯服务"},
    {"symbol": "XLY", "secid": "107.XLY", "name": "可选消费"},
    {"symbol": "XLP", "secid": "107.XLP", "name": "日常消费"},
    {"symbol": "XLF", "secid": "107.XLF", "name": "金融"},
    {"symbol": "XLV", "secid": "107.XLV", "name": "医疗保健"},
    {"symbol": "XLI", "secid": "107.XLI", "name": "工业"},
    {"symbol": "XLE", "secid": "107.XLE", "name": "能源"},
    {"symbol": "XLB", "secid": "107.XLB", "name": "原材料"},
    {"symbol": "XLU", "secid": "107.XLU", "name": "公用事业"},
    {"symbol": "XLRE", "secid": "107.XLRE", "name": "房地产"},
]

INDEX_CARDS = [
    {"symbol": "SPX", "secid": "100.SPX", "name": "标普 500", "kind": "index"},
    {"symbol": "COMP", "secid": "100.NDX", "name": "纳斯达克综合", "kind": "index"},
    {"symbol": "DJIA", "secid": "100.DJIA", "name": "道琼斯工业", "kind": "index"},
    {"symbol": "IWM", "secid": "107.IWM", "name": "罗素 2000", "kind": "etf"},
]

MACRO_SERIES = {
    "DGS10": {"label": "10 年期美债收益率", "unit": "%", "freq": "d", "kind": "rate"},
    "DGS2": {"label": "2 年期美债收益率", "unit": "%", "freq": "d", "kind": "rate"},
    "DGS1": {"label": "1 年期美债收益率", "unit": "%", "freq": "d", "kind": "rate"},
    "DGS3MO": {"label": "3 个月美债收益率", "unit": "%", "freq": "d", "kind": "rate"},
    "DGS5": {"label": "5 年期美债收益率", "unit": "%", "freq": "d", "kind": "rate"},
    "DGS7": {"label": "7 年期美债收益率", "unit": "%", "freq": "d", "kind": "rate"},
    "DGS20": {"label": "20 年期美债收益率", "unit": "%", "freq": "d", "kind": "rate"},
    "DGS30": {"label": "30 年期美债收益率", "unit": "%", "freq": "d", "kind": "rate"},
    "T10Y2Y": {"label": "10Y-2Y 利差", "unit": "%", "freq": "d", "kind": "spread"},
    "CPIAUCSL": {"label": "CPI 同比", "unit": "%", "freq": "m", "kind": "inflation", "yoy": True},
    "CPILFESL": {"label": "核心 CPI 同比", "unit": "%", "freq": "m", "kind": "inflation", "yoy": True},
    "PCEPI": {"label": "PCE 物价指数", "unit": "index", "freq": "m", "kind": "inflation", "yoy": True},
    "UNRATE": {"label": "美国失业率", "unit": "%", "freq": "m", "kind": "labor"},
    "FEDFUNDS": {"label": "联邦基金利率", "unit": "%", "freq": "m", "kind": "rate"},
    "DFEDTARU": {"label": "联邦基金目标区间上限", "unit": "%", "freq": "d", "kind": "rate"},
    "DFEDTARL": {"label": "联邦基金目标区间下限", "unit": "%", "freq": "d", "kind": "rate"},
    "EFFR": {"label": "有效联邦基金利率 EFFR", "unit": "%", "freq": "d", "kind": "rate"},
    "SOFR": {"label": "担保隔夜融资利率 SOFR", "unit": "%", "freq": "d", "kind": "rate"},
    "IORB": {"label": "准备金余额利率 IORB", "unit": "%", "freq": "d", "kind": "rate"},
    "RRPONTSYD": {"label": "隔夜逆回购规模", "unit": "billion USD", "freq": "d", "kind": "liquidity"},
    "WRESBAL": {"label": "银行准备金余额", "unit": "million USD", "freq": "w", "kind": "liquidity"},
    "VIXCLS": {"label": "VIX 恐慌指数", "unit": "", "freq": "d", "kind": "volatility"},
    "DTWEXBGS": {"label": "美元指数（广义）", "unit": "", "freq": "d", "kind": "dollar"},
    "DEXJPUS": {"label": "美元兑日元", "unit": "JPY/USD", "freq": "d", "kind": "dollar"},
    "GDPC1": {"label": "美国实际 GDP 同比", "unit": "%", "freq": "q", "kind": "growth", "yoy": True},
    "UMCSENT": {"label": "密歇根消费者信心", "unit": "", "freq": "m", "kind": "sentiment"},
    "T10Y3M": {"label": "10Y-3M 利差", "unit": "%", "freq": "d", "kind": "spread"},
    "DFII5": {"label": "5 年期实际收益率", "unit": "%", "freq": "d", "kind": "rate"},
    "DFII10": {"label": "10 年期实际收益率", "unit": "%", "freq": "d", "kind": "rate"},
    "T10YIE": {"label": "10 年期盈亏平衡通胀", "unit": "%", "freq": "d", "kind": "inflation"},
    "T5YIFR": {"label": "5y5y 远期通胀预期", "unit": "%", "freq": "d", "kind": "inflation"},
    CREDIT_SERIES["ig"]: {"label": "美国投资级债 OAS", "unit": "%", "freq": "d", "kind": "credit"},
    CREDIT_SERIES["hy"]: {"label": "美国高收益债 OAS", "unit": "%", "freq": "d", "kind": "credit"},
    CREDIT_SERIES["bb"]: {"label": "美国 BB 级债 OAS", "unit": "%", "freq": "d", "kind": "credit"},
    CREDIT_SERIES["b"]: {"label": "美国单 B 级债 OAS", "unit": "%", "freq": "d", "kind": "credit"},
    CREDIT_SERIES["ccc"]: {"label": "美国 CCC 及以下债 OAS", "unit": "%", "freq": "d", "kind": "credit"},
    "BAA10Y": {"label": "Baa-10Y 信用利差", "unit": "%", "freq": "d", "kind": "credit"},
    "NFCI": {"label": "芝加哥联储金融条件指数", "unit": "index", "freq": "w", "kind": "conditions"},
    "CFNAI": {"label": "芝加哥联储全国活动指数", "unit": "index", "freq": "m", "kind": "activity"},
    "ICSA": {"label": "美国初请失业金人数", "unit": "人", "freq": "w", "kind": "labor"},
    "CCSA": {"label": "美国续请失业金人数", "unit": "人", "freq": "w", "kind": "labor"},
    "PAYEMS": {"label": "美国非农就业人数", "unit": "千人", "freq": "m", "kind": "labor"},
    "CES0500000003": {"label": "私营部门平均时薪", "unit": "USD/hr", "freq": "m", "kind": "labor", "yoy": True},
    "LNS12300060": {"label": "25–54 岁黄金年龄就业率", "unit": "%", "freq": "m", "kind": "labor"},
    "INDPRO": {"label": "美国工业产出指数", "unit": "index", "freq": "m", "kind": "growth", "yoy": True},
    "PCEPILFE": {"label": "核心 PCE 物价指数", "unit": "index", "freq": "m", "kind": "inflation", "yoy": True},
    "PERMIT": {"label": "美国新屋许可", "unit": "千套", "freq": "m", "kind": "housing"},
    "M2SL": {"label": "美国 M2 货币供应", "unit": "billion USD", "freq": "m", "kind": "liquidity"},
    "WALCL": {"label": "美联储总资产", "unit": "million USD", "freq": "w", "kind": "liquidity"},
    "CFNAIMA3": {"label": "CFNAI 三个月移动平均", "unit": "index", "freq": "m", "kind": "activity"},
    "SAHMREALTIME": {"label": "Sahm 规则实时指标", "unit": "百分点", "freq": "m", "kind": "labor"},
    "A191RL1Q225SBEA": {"label": "实际 GDP 环比折年率", "unit": "%", "freq": "q", "kind": "growth"},
    "GDPPOT": {"label": "CBO 实际潜在 GDP", "unit": "billion 2017 USD", "freq": "q", "kind": "growth"},
    "NROU": {"label": "CBO 自然失业率（NAIRU）", "unit": "%", "freq": "q", "kind": "labor"},
    "JTSJOR": {"label": "职位空缺率（JOLTS）", "unit": "%", "freq": "m", "kind": "labor"},
    "JTSJOL": {"label": "职位空缺数（JOLTS）", "unit": "千人", "freq": "m", "kind": "labor"},
    "UNEMPLOY": {"label": "失业人数", "unit": "千人", "freq": "m", "kind": "labor"},
    "JTSQUR": {"label": "主动离职率（Quits）", "unit": "%", "freq": "m", "kind": "labor"},
    "CORESTICKM159SFRBATL": {"label": "亚特兰大联储粘性核心 CPI", "unit": "%", "freq": "m", "kind": "inflation"},
    "CUSR0000SAH1": {"label": "CPI 住房分项（Shelter）", "unit": "index", "freq": "m", "kind": "inflation", "yoy": True},
    "CUSR0000SACL1E": {"label": "CPI 核心商品", "unit": "index", "freq": "m", "kind": "inflation", "yoy": True},
    "CUSR0000SASLE": {"label": "CPI 核心服务（不含能源）", "unit": "index", "freq": "m", "kind": "inflation", "yoy": True},
    "THREEFYTP10": {"label": "10Y 美债期限溢价（Kim-Wright）", "unit": "%", "freq": "d", "kind": "rate"},
    "GFDEGDQ188S": {"label": "美国联邦政府债务占 GDP 比重", "unit": "%", "freq": "q", "kind": "fiscal"},
    "FYFSGDA188S": {"label": "美国联邦财政盈余/赤字占 GDP", "unit": "%", "freq": "a", "kind": "fiscal"},
    "USREC": {"label": "NBER 官方衰退期标识", "unit": "flag", "freq": "m", "kind": "activity"},
    "WDTGAL": {"label": "美国财政部一般账户", "unit": "million USD", "freq": "w", "kind": "liquidity"},
    "WRBWFRBL": {"label": "银行在美联储的准备金余额", "unit": "million USD", "freq": "w", "kind": "liquidity"},
    # --- Central-Bank Official Models & Fed FSR Financial Stability Series ---
    "NFCIRISK": {"label": "NFCI 风险分项（芝加哥联储）", "unit": "index", "freq": "w", "kind": "conditions"},
    "NFCICREDIT": {"label": "NFCI 信用分项（芝加哥联储）", "unit": "index", "freq": "w", "kind": "conditions"},
    "NFCILEVERAGE": {"label": "NFCI 杠杆分项（芝加哥联储）", "unit": "index", "freq": "w", "kind": "conditions"},
    "ANFCI": {"label": "周期调整金融条件 ANFCI", "unit": "index", "freq": "w", "kind": "conditions"},
    "STLFSI4": {"label": "圣路易斯联储金融压力指数", "unit": "index", "freq": "w", "kind": "conditions"},
    "MEDCPIM158SFRBCLE": {"label": "克利夫兰联储中位数 CPI", "unit": "%", "freq": "m", "kind": "inflation"},
    "TRMMEANCPIM158SFRBCLE": {"label": "克利夫兰联储 16% 截尾均值 CPI", "unit": "%", "freq": "m", "kind": "inflation"},
    "PCETRIM12M159SFRBDAL": {"label": "达拉斯联储截尾均值 PCE", "unit": "%", "freq": "m", "kind": "inflation"},
    "EXPINF1YR": {"label": "克利夫兰联储 1 年通胀预期模型", "unit": "%", "freq": "m", "kind": "inflation"},
    "MICH": {"label": "密歇根大学 1 年通胀预期", "unit": "%", "freq": "m", "kind": "inflation"},
    "DRTSCILM": {"label": "美联储 SLOOS 工商业贷款收紧净比例", "unit": "%", "freq": "q", "kind": "credit"},
    "RECPROUSM156N": {"label": "Chauvet-Piger 美国衰退概率模型", "unit": "%", "freq": "m", "kind": "activity"},
    "GDPNOW": {"label": "亚特兰大联储 GDPNow 实时增速", "unit": "%", "freq": "q", "kind": "growth"},
    "ECIALLCIV": {"label": "雇佣成本指数 ECI（全口径）", "unit": "index", "freq": "q", "kind": "labor", "yoy": True},
    "FRBKCLMCILA": {"label": "堪萨斯联储劳动力活动水平 LMCI", "unit": "index", "freq": "m", "kind": "labor"},
    "FRBKCLMCIM": {"label": "堪萨斯联储劳动力动量 LMCI", "unit": "index", "freq": "m", "kind": "labor"},
    "TDSP": {"label": "美国家庭偿债比率（占可支配收入）", "unit": "%", "freq": "q", "kind": "stability"},
    "HDTGPDUSQ163N": {"label": "美国家庭债务占 GDP 比重", "unit": "%", "freq": "q", "kind": "stability"},
    "DRCCLACBS": {"label": "商业银行信用卡贷款违约率", "unit": "%", "freq": "q", "kind": "stability"},
    "BCNSDODNS": {"label": "非金融企业债务余额（Z.1）", "unit": "million USD", "freq": "q", "kind": "stability", "yoy": True},
    "NCBCMDPMVCE": {"label": "非金融企业债务占市值比（Z.1）", "unit": "%", "freq": "q", "kind": "stability"},
    "CSUSHPINSA": {"label": "Case-Shiller 全美房价指数", "unit": "index", "freq": "m", "kind": "stability", "yoy": True},
    "MMMFFAQ027S": {"label": "美国货币市场基金总资产", "unit": "million USD", "freq": "q", "kind": "stability"},
}

# 首屏只请求这组序列；其余注册项继续供宏观序列浏览器按需读取。
MACRO_OVERVIEW_SERIES = (
    "DGS3MO",
    "DGS1",
    "DGS2",
    "DGS5",
    "DGS7",
    "DGS10",
    "DGS20",
    "DGS30",
    "THREEFYTP10",
    "DFII5",
    "DFII10",
    "T10YIE",
    "T5YIFR",
    "CPIAUCSL",
    "CPILFESL",
    "PCEPI",
    "PCEPILFE",
    "CORESTICKM159SFRBATL",
    "CUSR0000SAH1",
    "CUSR0000SACL1E",
    "CUSR0000SASLE",
    "UNRATE",
    "NROU",
    "SAHMREALTIME",
    "PAYEMS",
    "ICSA",
    "CCSA",
    "CES0500000003",
    "LNS12300060",
    "JTSJOR",
    "JTSJOL",
    "UNEMPLOY",
    "JTSQUR",
    "FEDFUNDS",
    "DFEDTARU",
    "DFEDTARL",
    "EFFR",
    "SOFR",
    "IORB",
    "NFCI",
    "BAA10Y",
    CREDIT_SERIES["ig"],
    CREDIT_SERIES["hy"],
    "A191RL1Q225SBEA",
    "GDPC1",
    "GDPPOT",
    "CFNAIMA3",
    "INDPRO",
    "PERMIT",
    "GFDEGDQ188S",
    "FYFSGDA188S",
    "USREC",
    "WALCL",
    "WDTGAL",
    "RRPONTSYD",
    "WRBWFRBL",
    "NFCIRISK",
    "NFCICREDIT",
    "NFCILEVERAGE",
    "STLFSI4",
    "MEDCPIM158SFRBCLE",
    "TRMMEANCPIM158SFRBCLE",
    "PCETRIM12M159SFRBDAL",
    "EXPINF1YR",
    "MICH",
    "DRTSCILM",
    "RECPROUSM156N",
    "GDPNOW",
    "ECIALLCIV",
    "FRBKCLMCILA",
    "FRBKCLMCIM",
)
for _series_id, _meta in MACRO_SERIES.items():
    _meta["overview"] = _series_id in MACRO_OVERVIEW_SERIES
    _meta["ttl"] = FRED_TTL_BY_FREQ[_meta["freq"]]
    _meta["source"] = FRED_SOURCE_METADATA["name"]
    _meta["source_url"] = f"https://fred.stlouisfed.org/series/{_series_id}"

# NYSE / Nasdaq full-day closures used for the market clock (2026–2027).
MARKET_HOLIDAYS_2026 = {
    "2026-01-01",
    "2026-01-19",
    "2026-02-16",
    "2026-04-03",
    "2026-05-25",
    "2026-06-19",
    "2026-07-03",
    "2026-09-07",
    "2026-11-26",
    "2026-12-25",
}
MARKET_HOLIDAYS_2027 = {
    "2027-01-01",
    "2027-01-18",
    "2027-02-15",
    "2027-03-26",
    "2027-05-31",
    "2027-06-18",
    "2027-07-05",
    "2027-09-06",
    "2027-11-25",
    "2027-12-24",
}
MARKET_HOLIDAYS = MARKET_HOLIDAYS_2026 | MARKET_HOLIDAYS_2027

RANGE_MAP = {
    "1D": {"klt": 5, "lmt": 78, "intraday": True},
    "5D": {"klt": 15, "lmt": 130, "intraday": True},
    "1M": {"klt": 101, "lmt": 24, "intraday": False},
    "3M": {"klt": 101, "lmt": 68, "intraday": False},
    "6M": {"klt": 101, "lmt": 135, "intraday": False},
    "YTD": {"klt": 101, "lmt": 260, "intraday": False},
    "1Y": {"klt": 101, "lmt": 260, "intraday": False},
    "3Y": {"klt": 101, "lmt": 780, "intraday": False},
    "5Y": {"klt": 101, "lmt": 1300, "intraday": False},
    "MAX": {"klt": 102, "lmt": 1200, "intraday": False},
}
