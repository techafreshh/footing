# CoinGecko API probe

Generated: 2026-12-07T18:46:02.216Z

Key handling: the request key was sent only as the x-cg-pro-api-key header. The key value and all request headers are never written to this document; URLs below are redacted.

## Entity resolution

The live companies listing currently has no entity IDs (rows carry name, symbol, country and holding fields but no id/entity_id/slug), so exact name matching is the only resolution path. The probe pages entities/list with per_page=250 and page=1,2,... until a page returns fewer than 250 rows, then resolves the history entity in order: direct id/entity_id/slug from the companies listing, then the governments listing, then a unique case-insensitive name match against the merged entities authority. coin_ids is not a documented parameter on entities/list and is never sent there; holder filtering is client-side only.

## Treasury listing (companies)

- Method/URL: `GET https://pro-api.coingecko.com/api/v3/companies/public_treasury/solana`
- Status: 200
- Content-Type: application/json; charset=utf-8
- Top-level shape: object{total_holdings: number, total_value_usd: number, market_cap_dominance: number, companies: array[24] of object{name, symbol, country, total_holdings, total_entry_value_usd, total_current_value_usd, percentage_of_total_supply}}
- Top-level keys: total_holdings, total_value_usd, market_cap_dominance, companies
- First-row keys: name, symbol, country, total_holdings, total_entry_value_usd, total_current_value_usd, percentage_of_total_supply
- Row count: 24
- First-item sample: `{"total_holdings":18822495.38,"total_value_usd":1136807141.6586683,"market_cap_dominance":3.17,"companies":[{"name":"Forward Industries","symbol":"FWDI.US","country":"US","total_holdings":8727694,"total_entry_value_usd":0,"total_current_value_usd":527119527.4115407,"percentage_of_total_supply":1.47},{"name":"DeFi Development Corp.","symbol":"DFDV.US","country":"US","total_holdings":2600948,"total_entry_value_usd":0,"total_current_value_usd":157087368.1618526,"percentage_of_total_supply":0.438},{…(truncated)`
- Date fields: (none observed)
- Pagination: object keys [total_holdings, total_value_usd, market_cap_dominance, companies]; no pagination metadata fields observed
- Rate-limit headers: (none observed)

## Entities list

- Method/URL: `GET https://pro-api.coingecko.com/api/v3/entities/list?per_page=250&page=1`
- Status: 200
- Content-Type: application/json; charset=utf-8
- Top-level shape: array[100] of object{id: string, symbol: string, name: string, country: string, figi: string}
- Top-level keys: (bare array)
- First-row keys: id, symbol, name, country, figi
- Row count: 100
- Pages: 1 (per-page counts: 100) — the only page observed on 2026-12-07; the fetcher keeps paging with per_page=250 until a short page, so listings sorting after this page (e.g. Upexi, SOL Strategies) resolve once a multi-page authority is recorded.
- First-item sample: `{"id":"333d","symbol":"T3D.AX","name":"333D","country":"AU","figi":"BBG000Q5HMF6"}`
- Date fields: (none observed)
- Pagination: top level is a bare array[100] with no pagination envelope; paging is driven by request page/per_page params
- Rate-limit headers: (none observed)

## Treasury listing (governments)

- Method/URL: `GET https://pro-api.coingecko.com/api/v3/governments/public_treasury/solana`
- Status: 200
- Content-Type: application/json; charset=utf-8
- Top-level shape: object{total_holdings: number, total_value_usd: number, market_cap_dominance: number, governments: array[0]}
- Top-level keys: total_holdings, total_value_usd, market_cap_dominance, governments
- First-row keys: (no rows)
- Row count: 0
- First-item sample: `{"total_holdings":0,"total_value_usd":0,"market_cap_dominance":0,"governments":[]}`
- Date fields: (none observed)
- Pagination: object keys [total_holdings, total_value_usd, market_cap_dominance, governments]; no pagination metadata fields observed
- Rate-limit headers: (none observed)

## Transaction history page 1

- Method/URL: `GET https://pro-api.coingecko.com/api/v3/public_treasury/forward-industries/transaction_history?page=1&per_page=250`
- Status: 200
- Content-Type: application/json; charset=utf-8
- Top-level shape: object{transactions: array[10] of object{date, source_url, coin_id, type, holding_net_change, transaction_value_usd, holding_balance, average_entry_value_usd}}
- First-item sample: `{"transactions":[{"date":1794268800000,"source_url":"https://www.globenewswire.com/news-release/2026/11/10/3400206/0/en/forward-industries-grows-sol-holdings-to-approximately-8-7-million-sol-increasing-sol-per-share-to-0-0824.html","coin_id":"solana","type":"buy","holding_net_change":226396,"transaction_value_usd":0,"holding_balance":8727694,"average_entry_value_usd":0},{"date":1790812800000,"source_url":"https://www.globenewswire.com/news-release/2026/10/01/3373414/0/en/forward-industries-grows…(truncated)`
- Date fields: date=1794268800000 → milliseconds (heuristic); date=1790812800000 → milliseconds (heuristic); date=1789948800000 → milliseconds (heuristic)
- holding_net_change signedness: sampled 10 signed value(s): 0 negative, 10 positive, 0 zero — field is signed (negative = outflow, positive = inflow)
- Pagination: object keys [transactions]; no pagination metadata fields observed
- Rate-limit headers: (none observed)

## Transaction history page 2

- Method/URL: `GET https://pro-api.coingecko.com/api/v3/public_treasury/forward-industries/transaction_history?page=2&per_page=250`
- Status: 200
- Content-Type: application/json; charset=utf-8
- Top-level shape: object{transactions: array[0]}
- First-item sample: `{"transactions":[]}`
- Date fields: (none observed)
- holding_net_change signedness: no holding_net_change / delta field observed in sampled bodies
- Pagination: object keys [transactions]; no pagination metadata fields observed
- Rate-limit headers: (none observed)

## Coin history price

- Method/URL: `GET https://pro-api.coingecko.com/api/v3/coins/solana/history?date=01-01-2025&localization=false`
- Status: 200
- Content-Type: application/json; charset=utf-8
- Top-level shape: object{id: string, symbol: string, name: string, image: object{thumb: string, small: string}, market_data: object{current_price: object{usd, aed, ars, aud, bdt, bhd, bmd, brl, cad, chf, clp, cny, czk, dkk, eur, gbp, gel, hkd, huf, idr, ils, inr, jpy, krw, kwd, lkr, mmk, mxn, myr, ngn, nok, nzd, php, pkr, pln, rub, sar, sek, sgd, thb, try, twd, uah, vnd, zar, xdr, xag, xau, btc, bits, sats, eth, ltc, bch, bnb, eos, xrp, xlm, link, dot, yfi, sol}, market_cap: object{usd, aed, ars, aud, bdt, bhd, bmd, brl, cad, chf, clp, cny, czk, dkk, eur, gbp, gel, hkd, huf, idr, ils, inr, jpy, krw, kwd, lkr, mmk, mxn, myr, ngn, nok, nzd, php, pkr, pln, rub, sar, sek, sgd, thb, try, twd, uah, vnd, zar, xdr, xag, xau, btc, bits, sats, eth, ltc, bch, bnb, eos, xrp, xlm, link, dot, yfi, sol}, total_volume: object{usd, aed, ars, aud, bdt, bhd, bmd, brl, cad, chf, clp, cny, czk, dkk, eur, gbp, gel, hkd, huf, idr, ils, inr, jpy, krw, kwd, lkr, mmk, mxn, myr, ngn, nok, nzd, php, pkr, pln, rub, sar, sek, sgd, thb, try, twd, uah, vnd, zar, xdr, xag, xau, btc, bits, sats, eth, ltc, bch, bnb, eos, xrp, xlm, link, dot, yfi, sol}}, public_interest_stats: object{alexa_rank: object, bing_matches: object}}
- First-item sample: `{"id":"solana","symbol":"sol","name":"Solana","image":{"thumb":"https://coin-images.coingecko.com/coins/images/4128/thumb/solana.png?1718769756","small":"https://coin-images.coingecko.com/coins/images/4128/small/solana.png?1718769756"},"market_data":{"current_price":{"usd":189.1308219492221,"aed":694.6775090194927,"ars":194925.14728895164,"aud":305.3870795007236,"bdt":22602.414584250742,"bhd":71.30912858444691,"bmd":189.1308219492221,"brl":1191.089177389616,"cad":271.88785005543343,"chf":171.677…(truncated)`
- Date fields: (none observed)
- Pagination: object keys [id, symbol, name, image, market_data, public_interest_stats]; no pagination metadata fields observed
- Rate-limit headers: (none observed)

## NEGATIVE unknown entity (404 behavior)

- Method/URL: `GET https://pro-api.coingecko.com/api/v3/public_treasury/__footing_probe_missing__/transaction_history?page=1&per_page=250`
- Status: 404
- Content-Type: application/json; charset=utf-8
- Top-level shape: object{status: object{timestamp: string, error_code: number, error_message: string}}
- First-item sample: `{"status":{"timestamp":"2026-12-07T18:46:10.705Z","error_code":404,"error_message":"Entity not found, please refer to /entities/list endpoint to retrieve the right entity id"}}`
- Date fields: (none observed)
- holding_net_change signedness: no holding_net_change / delta field observed in sampled bodies
- Pagination: object keys [status]; no pagination metadata fields observed
- Rate-limit headers: (none observed)

## Entitlement errors

No 401/403 entitlement errors were observed; all required calls returned 2xx with the provided key.

probe_gate: passed
