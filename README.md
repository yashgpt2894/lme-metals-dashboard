# LME Metals Desk — Non-Ferrous & Ferrous Prices Dashboard

Live institutional tracking dashboard for **London Metal Exchange (LME)** Non-Ferrous and Ferrous contracts.

- **Live Dashboard:** https://yashgpt2894.github.io/lme-metals-dashboard/
- **Live JSON Feed:** https://yashgpt2894.github.io/lme-metals-dashboard/data/lme-prices.json

## Verified Data Sources (Zero Fabricated Data)
1. **Westmetall (LME Official):** Daily Official Cash Settlement, 3-Month, LME Warehouse Stocks, and 120-trading-day history for Copper, Aluminium, Zinc, Nickel, Lead, and Tin.
2. **Metalmetre (LME Official):** Official Cash & 3-Month Settlement for Aluminium Alloy, NASAAC, Cobalt, and G4 FX rates.
3. **TradingView (LME Cash-Settled Futures):** Front-month, 3-Month, and 12-month forward curves for LME Lithium Hydroxide CIF (Fastmarkets MB), Steel Scrap CFR Turkey (Platts), Steel Rebar FOB Turkey (Platts), Steel HRC FOB China (Argus), Steel HRC NW Europe (Argus), Steel Scrap CFR India (Platts), Steel Scrap CFR Taiwan (Argus), and Steel HRC N. America (Platts).

## Automated Refresh
`.github/workflows/refresh-lme-data.yml` runs `scripts/fetch_lme_data.py` twice every weekday (and on manual `workflow_dispatch`) to keep `data/lme-prices.json` updated.
