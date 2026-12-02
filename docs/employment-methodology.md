# Employment estimate: method and sources

Status: sources, controls, maths and checks are in place. The cropland layer, the allocation stage and the
simulation wiring are not built yet. Every figure below is modelled, not counted.

## Method in one paragraph
Employed residents come from PSA's Labor Force Survey (LFS) totals, not from a jobs-per-resident ratio. They are
split into sectors with the **relative labour productivity (RLP) method** and then fitted to the controls by
**iterative proportional fitting (raking)**. Agricultural jobs are placed on cropland, the rest on buildings.

## 1. Control totals
LFS 2024P employed (Quickstat, October 2026): Negros Occidental excluding Bacolod 1,077k, Bacolod 277k. These
replace the old 0.463 jobs-per-resident constant, which is Bacolod's own ratio (0.461). The rest of the province
is 0.411 (1,077k / 2,623,172 residents), so 0.463 overstated it by 13%.

An LGU's employed residents are `E_L = E_control × (LGU population aged 15+ / control-area population aged 15+)`,
using PSA 2020 age bands.

## 2. Sector split (RLP bridge)
`RLP_s = output share_s / employment share_s` (1.0 = the average worker). Worked example: output 10 / 35 / 55 and
labour 30 / 20 / 50 for agriculture / manufacturing / services give RLP 0.33 / 1.75 / 1.10, i.e. 3.0 / 0.57 / 0.91
jobs per unit of output.

- **Preferred path:** employment shares straight from the LFS or CPH industry table for Negros Occidental (not yet
  obtained).
- **Fallback path:** `e_s ∝ g_s / RLP_s` with provincial output shares `g_s` (Table 17.1, 2021: agriculture
  22.4%, industry 28.7%, services 48.9%) and RLP from regional or national data. The output records which path ran.

RLP only matters in this bridge. Once sub-area output proxies are scaled to the province total, RLP cancels, so it is
not applied again below province level.

## 3. Fitting and placement
1. Seed matrix (sector × LGU) from proxies: cropland hectares for agriculture, industrial floor area for industry,
   commercial and civic floor area × zonal value for services.
2. Margins: sector totals `E × e_s`; LGU totals from step 1. Registered jobs (NOSEPT 5.3b) are a second margin for
   non-agriculture; Bacolod is the 5.3a total minus the 5.3b sum (115,616, inferred).
3. Rake until both margins match. Unregistered (farm and informal) jobs are the remainder, spread by resident workers,
   agriculture by cropland.
4. Agricultural jobs go to ~250 m cropland cells; other jobs go to buildings by floor weight and class.
5. Run low / central / high (RLP source and crop weights vary); store the range.

## 4. Sources
Register with hashes: `config/employment_sources.json`. Numbers copied from sources: `config/employment_controls.json`.
Parser: `scripts/parse_nosept_employment.py`. Maths: `scripts/employment_method.py` (tests in
`scripts/test_employment_method.py`). Audit: `uv run python -I scripts/verify_employment_sources.py` (20 checks:
file hashes, table sums, a parse-versus-stored comparison, the LFS identity, population against the PSA workbook).

| Tier | Meaning |
|---|---|
| A | Published table read as printed |
| B | Derived from published tables (Bacolod's registered jobs) |
| C | Assumption (the missing LFS industry split) |

The Quickstat's GRDP 2025 industry value prints as `147,841,G35`. It is reconstructed as 147,841,935 from the printed
total and flagged in the register and tests.

## 5. Known gaps
- **No industry split for Negros Occidental.** The LFS or CPH 2020 gainful-workers table is still needed. PSA's Region VI
  site and the FOI portal block automated clients, so the file has to be downloaded by hand.
- **Registered jobs are about 9% of employed residents** outside Bacolod (94,177 of 1,077k), so agriculture and informal
  work dominate and are estimated, not observed.
- **Fishing** sits inside "agriculture, forestry and fishing" and is placed on cropland in the first version.
- **Years differ:** CPH 2020, WorldCover and NOSEPT 2021, LFS 2024P (preliminary), GRDP 2021 and 2023-25.
- **Commuting** (residence versus workplace) comes from the existing origin-destination model, not a measurement.

## 6. Plausibility flag: agriculture per cropland hectare
WorldCover finds 155,803 ha of cropland in the 32 LGUs. A scenario run with 30% of employment in agriculture
(`build_employment.py --shares 0.30,0.18,0.52`, not a source) gives 2.6 agricultural workers per cropland hectare,
which is high for sugarcane and rice. Either the true agriculture share is lower, cropland is undercounted (tree crops,
fishponds and coconut are other classes), or LFS counts part-time and seasonal workers. The real LFS or CPH industry
share, plus an area source such as the Sugar Regulatory Administration or the Bureau of Agricultural Statistics, is needed
before any agricultural job count is published.

## 7. Build status
`build_cropland.py` (all 32 places), `build_employment.py` (totals for all 32 LGUs; sector split waits for real shares),
and the audit run. Not built: writing agricultural jobs into the simulation as cropland pseudo-buildings, the
industry-aware building work weights, and the web layer.
