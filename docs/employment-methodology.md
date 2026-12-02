# Employment estimate: method and sources

Status: sources, controls, maths and checks are in place. The cropland layer, the allocation stage and the
simulation wiring are not built yet. Every figure below is modelled, not counted.

## Method in one paragraph
Employed residents come from PSA's Labor Force Survey (LFS) totals, not from a jobs-per-resident ratio. They are
split into sectors with the **relative labour productivity (RLP) method** and then fitted to the controls by
**iterative proportional fitting (raking)**. Agricultural jobs are placed on cropland, the rest on buildings.

## 1. Control totals
LFS 2024P employed (Quickstat, October 2026): Negros Occidental excluding Bacolod 1,077k, Bacolod 277k. These
replace the old 0.463 jobs-per-resident constant, which is Bacolod's own ratio against the 2020 census (0.461). Against
the same-year PSA 2024 POPCEN (2,680,477 residents outside Bacolod, 624,787 in Bacolod) the ratios are 0.402 and 0.443,
so 0.463 overstated the rest of the province by about 15%.

An LGU's employed residents are `E_L = E_control × (LGU population aged 15+ / control-area population aged 15+)`,
using PSA 2020 age bands carried to 2024 (see section 11).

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
- **Years differ:** POPCEN 2024 (totals) and CPH 2020 (age shape), WorldCover and NOSEPT 2021, LFS 2024P (preliminary), GRDP 2021 and 2023-25.
- **Commuting** (residence versus workplace) comes from the existing origin-destination model, not a measurement.

## 6. Sector shares now in use
PSA LFS January 2026 Table 8 (by industry), Negros Island Region, as a regional proxy for Negros Occidental:
agriculture 28.2% (agriculture and forestry 25.5% + fishing 2.7%), industry 15.3%, services 56.5%
(`config/employment_lfs_2026_01.json`, parsed by `scripts/parse_lfs_industry.py`). Table 7 (occupation) gives a floor:
skilled agricultural workers are 11.9% of employed. Path recorded in the output: `lfs-regional`.

Limits: the region includes Negros Oriental, Siquijor and Bacolod (Bacolod is urban, so Negros Occidental outside
Bacolod is probably more agricultural than the regional figure); the standard error of the agriculture and forestry
share is 1.9 points; it is one survey month (January, sugar milling season). The CPH 2020 province table would replace it.

## 7. Control totals and their error
LFS Table 1 (2024f): Negros Occidental excluding Bacolod has 1,817.3k aged 15+, a labor force of 1,126.8k and a participation
rate of 62.0%; Bacolod 443.2k, 285.3k and 64.4%. The labor-force coefficient of variation is 8.4% (Bacolod 7.3%, NIR 5.2%),
so the 1,077k employed control is uncertain by about that much at one standard error. The output carries this as
`control_uncertainty_cv_percent`. Employed (Quickstat 2024P) is below the labor force in both areas, and the implied
unemployed (49.8k) agrees with the 52k the Quickstat prints.

## 8. Agriculture per hectare: reported, not judged
Fishing (2.7% of employment) is placed on shore cells, not on cropland. Agriculture and forestry (25.5%) gives 344,846
persons on 155,803 ha of WorldCover cropland, 2.21 persons per hectare (central). The "about 1 per hectare" figure
discussed earlier came from Table 7's skilled-agricultural occupation share (11.9%). That share is a floor, because
farm labourers are classed as elementary occupations, so it is not a labour coefficient. LFS counts persons with any
paid work in the reference week, including part-time and seasonal work, not full-time equivalents.

No source behind a "too high" or "too low" judgement exists yet. The PSA Census of Agriculture and Fisheries for Negros
Occidental (farms, farm area, persons working on farms) and the Sugar Regulatory Administration's sugarcane area would
give a sourced band and a check on WorldCover's cropland area. Until then the density is reported, not judged.

## 9. Uncertainty
Low and high runs move the agriculture and fishing shares by ±1.96 published standard errors (Table 8: 1.86 and 0.56
points) and the employment totals by ±1.96 × CV (Table 1: 8.4% for Negros Occidental, 7.3% for Bacolod), giving
1.14 M to 1.57 M jobs for the province. This is sampling error only. The regional-proxy and year-mismatch errors come on
top and are not quantified.

## 10. Where the numbers go
- `employment` stage: `public/data/<place>/employment.json` holds the LGU's figures, jobs per cropland and fishing cell
  (in `cropland_cells.json` order), per-barangay farm and fishing jobs, and low/high ratios.
- `network` stage: `jobs_total` (building jobs) = industry + services. Farm and fishing jobs go on barangay zones as
  `jobs_fixed`. The 0.463 ratio is now only a fallback when no `employment.json` exists.
- `mobility` stage: cells become work destinations (`docs/traffic-simulation.md`, "Fields and fishing").
- Web: the "Cropland & farm jobs" layer shows cells, anchors and modelled jobs with their range.
- QA: `employment cells` and `employment total` checks in `build/<place>/qa.json`. The stage runs the source audit
  first and stops on any FAIL.
- `barangay-employment` stage: `public/data/<place>/barangay_employment.json` has jobs by sector, cropland hectares, shore
  cells, jobs per resident, farm jobs per hectare and the low/high jobs for every barangay. Farm and fishing jobs come
  from the cells inside the barangay. Industry and services come from the barangay's building-based zone jobs (campus
  zones count for their parent), rescaled to the LGU's industry + services total and split at the LGU's own
  industry:services ratio, because no barangay-level industry table exists. Farm jobs per hectare are equal for every
  barangay of an LGU by construction.
- Web: the barangay inspector (Overview card, Details section), the LGU inspector (tiles, Details section) and the
  Reports topic "Jobs & cropland" (province, LGU and barangay scope, with CSV and print export) read it.
  The inspector and the report can differ by one job where rounding is applied to different sums.

## 11. Population: 2024 totals and age structure
Barangay populations are the PSA 2024 Census of Population (as of 1 July 2024, `data/psa/2024_popcen_NIR_admin4.xlsx`).
Age bands keep each barangay's 2020 CPH shape, then are shifted by a per-band factor (2024 share / 2020 share) taken
from PSA's 2024 household population by age group for Negros Occidental (Bacolod separately,
`data/psa/2024_household_pop_age_NIR.csv`) and scaled to the 2024 total, so the bands add up exactly.
`barangay_demographics.json` keeps `population_2020` and records the shift factors. The employment stage spreads the LFS
controls over LGUs by 2024 population aged 15+ (2020 count scaled by each LGU's growth). The age shift is province-wide,
so differences between barangays inside an LGU are still the 2020 ones.
