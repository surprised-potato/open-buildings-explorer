# Data taxonomy: what lives on a building, what adds up

Status: survey of the data as built on 2026-12-02 (after the PSA 2024 population update). Where each dataset comes
from (top down or bottom up) is in `data-audit.md`. It answers two
questions for the inspector and ranking overhaul:

1. Which data can be applied **per building**, and which cannot?
2. Which data makes a good **indicator when summed** (or otherwise rolled up) **per barangay and per LGU**?

Checks quoted below were run on La Carlota, Bacolod and Sipalay, and the leak checks on all 32 places.

## 1. Four kinds of data

| Code | Kind | What a building value means | Example |
|---|---|---|---|
| **M** | Measured at the building | Observed on this footprint, from satellite, survey or map | first-seen year, surge band, POIs on it |
| **E** | Estimated at the building by rule | Computed from the building's own attributes and assumptions, with no control total | floors, floor area, structure value |
| **A** | Allocated to the building | A share of a barangay or LGU total, split by a weight. Only the total is sourced | residents, households, cars, kWh, jobs |
| **N** | Not per building | Lives on another spatial unit (a cell, road, LGU table or flow) and cannot be split onto buildings honestly | cropland, roads, LFS controls, trips |

An **A** value on one building is never a fact about that building. It only says how the total was spread.
In the building inspector, show it as "share of the barangay's X", not as a count.

## 2. Per-building data

| Data | Kind | Building field / file | Rule or source |
|---|---|---|---|
| Footprint, area, location | M | tiles, `mobility_buildings.bin` | Overture footprints |
| Year first seen (2016–2023) | M | `building_first_seen.bin`, tiles `fy` | Open Buildings 2.5D Temporal, 10 m Sentinel-2 |
| Storm-surge band, low-lying | M | `building_hazard.bin`, tiles `hz` | NOAH polygons, Copernicus DEM |
| Electricity class | M (proxy) | `building_electrification.bin`, tiles `el` | HREA 2020, 30 m pixels downscaled from 500 m |
| Places of interest on it | M | `building_pois.json` | OSM, Overture, Foursquare (coverage uneven) |
| Campus, school or hospital it belongs to | M | `campus_members.json`, `facility_capacity.json` | OSM outlines, name matching |
| BIR zonal value (₱/m² of land) | M at the street, inherited | `building_zonal.bin`, tiles `zv`, `zt` | BIR DOs 2023: nearest matching street. The match tier says how good the match is |
| Building class | E (only about 3.5% evidence-based) | tiles, `class_source` | rules plus a random forest |
| Height, floors, floor area | E (99.7% estimated) | tiles, `building_floors.json` | class and footprint rules |
| Land and structure value | E | `building_zonal.bin` | lot = footprint ÷ coverage (assumed); structure = floor area × assumed cost |
| Residents (census-matched) | A | `building_population.bin`, tiles `res` | PSA 2024 barangay total × home weight |
| Residents (WorldPop) | A | `building_population_worldpop.bin`, tiles `res_wp` | WorldPop 100 m cell × home weight. Not census-matched |
| Age mix | A (a copy) | none | the barangay's age shares applied to every building |
| Households, cars, motorcycles, vehicle segments | A | `building_socio.bin` | residents ÷ LGU household size. Province LTO registrations spread by income |
| Poverty likelihood, piped water, sanitation | A (tilted) | `building_socio.bin` | LGU table mean tilted by zonal-value or density rank |
| Electricity use (kWh) | A | `building_power.bin` × `_region/power_use.json` | utility sales by class × residents or floor-area intensity |
| Work, school and other activity weights | A | `mobility_buildings.bin` (4 weights) | zone jobs and students spread by class and floor area |
| School enrolment, hospital beds | A (school and hospital buildings only) | `facility_capacity.json` | DepEd LGU totals split by level and size. NOSEPT beds or typical beds by level |

## 3. Data that cannot go on buildings (N)

| Data | Native unit | Why not per building |
|---|---|---|
| Cropland area, farm jobs | 250 m cropland cells (`cropland_cells.json`) | Work happens on fields, not in buildings |
| Fishing jobs | shore cells | as above |
| Land cover shares | barangay (WorldCover 10 m) | describes land, not structures |
| Roads, bridges, lanes, surface | road edges (`road_inventory.json`) | linear features. Can be summed per barangay by geometry, not per building |
| Trips, commuting, LGU flows, congestion | zones and OD pairs (`travel_model_*`, `mobility_zones.json`) | movement between places |
| Barangay typology | barangay | a classification of the whole barangay |
| LFS employed, labour force, CV; registered jobs (NOSEPT 5.3) | LGU or control area | survey and registry totals. Only the method spreads them |
| DepEd enrolment totals, household size, poverty 2018, water levels, sanitation, LTO vehicles | LGU (NOSEPT 2022) | published per LGU. The barangay and building values are spreads of these |
| Utility sales by class | utility, then LGU | metered at the utility, not the building |
| Lit share by year (2013–2020) | barangay | stored per barangay only. Buildings keep the 2020 class |
| Hazard areas, watershed, power plants and projects | polygons, points | not about buildings (exposure is: see surge band) |

## 4. Roll-up rules
Every indicator gets one rule. Summing anything else gives nonsense.

| Rule | Use for | Barangay and LGU value |
|---|---|---|
| **Sum** | counts and amounts: residents, households, buildings, floor area, ₱ value, jobs, pupils, beds, kWh, cropland ha, road km | Σ over buildings or cells |
| **Ratio of sums** | rates: density, jobs per resident, beds per 1,000, kWh per resident, share of people in dark buildings | Σ numerator ÷ Σ denominator. Never the mean of building ratios |
| **Weighted mean** | likelihoods stored per building: poverty, piped water, sanitation | Σ (households × p) ÷ Σ households |
| **Median or percentile** | skewed prices: zonal value, value per m² | median over buildings or BIR street entries |
| **Count by class** | categorical fields: class, electricity class, surge band, first-seen year | histogram, then shares |
| **Do not roll up** | copies (the age mix on a building), match tiers, both population estimates added together | n/a |

Practical points:
- **Use the JSON totals for official figures.** The binary columns are rounded: Bacolod's building residents sum to
  624,799 against the census 624,787.
- **Sum each building once.** LGU building tables overlap their neighbours by about 300 m. Sum by the barangay
  assignment, or by the `lgu` owner in the region tiles, never by bounding box.
- **Pick one population source.** Census-matched and WorldPop residents are alternatives.

## 5. Which sums make good indicators

The question for each level: **does the figure carry information beyond the rule that spread it?** If a
barangay's value is an LGU figure times a weight, ranking barangays on it ranks the weight, not the barangay.

Sum-check column: "exact" means the building or barangay sum equals the sourced total by construction. Section 6 lists the gaps found
and fixed.

| Indicator | Kind | Sum check | Barangay indicator | LGU indicator | Notes |
|---|---|---|---|---|---|
| Residents 2024 | A | exact per barangay (all 3 checked) | **Good** (census) | **Good** (census) | |
| Population growth 2020–24 | barangay census ×2 | n/a | **Good** | **Good** | both years are counts |
| Age bands, dependency ratio | barangay | exact | **Good** (2020 shape, shifted province-wide) | **Good** | barangay differences are 2020's |
| Buildings, footprint area | M | exact | **Good** | **Good** | footprint completeness varies (see `datalayers.md` B8) |
| New buildings since 2017, new sites | M | exact | **Good** | **Good** | small low houses can be missed |
| Floor area | E | exact | Fair | Fair | floors estimated for 99.7% |
| Buildings and residents reached by surge | M × A | exact | **Good** | **Good** | coastal LGUs only |
| People in dark buildings | M × A | exact | **Good** (a place to check) | **Good** | satellite proxy |
| Median BIR zonal value | M (street) | median, not sum | **Good** | **Good** | tax floor, not market price |
| Total estimated property value | E | exact (additive) | Fair | Fair | dominated by assumed cost per m² and coverage |
| POIs by category | M | exact | Fair | Fair | follows mapping effort as much as activity |
| Cropland ha, fishing cells | N (cells) | exact | **Good** | **Good** | WorldCover 2021 |
| Farm and fishing jobs | N (cells) | exact | Fair (location only) | Fair | **farm jobs per ha are equal for every barangay of an LGU by construction**: do not rank barangays on it |
| Building-based jobs (industry and services) | A | exact (fixed, section 6) | Fair (shows where jobs sit: floor-area proxy) | Weak | **LGU jobs = LFS control × the LGU's share of residents aged 15+**, so jobs per resident across LGUs only reflects age structure. Use the sector mix, not the total |
| Industry vs services split per barangay | A | exact | **No** | Fair | barangays take the LGU's ratio |
| Households | A | within 0.2–1.1% | No (residents × constant) | Fair | LGU household size (NOSEPT) |
| Cars, motorcycles, households with no vehicle | A | within 0.1% at LGU, 1.5–8% per barangay (rounding) | **No** (zonal-value tilt) | Weak | the province LTO total is spread to LGUs by income, so LGU ranks follow poverty |
| Poverty incidence | A (tilted) | weighted mean | **No** | **Good** (PSA 2018 small-area) | |
| Piped water, sanitation | A (tilted) | weighted mean | **No** | **Good** (PHO / NOSEPT) | |
| Electricity use (kWh) | A | exact to utility factors | No | Fair | mostly reflects the utility and the class mix |
| School enrolment (pupils) | A | exact (fixed, section 6) | Weak (age-based split per school) | **Good** (DepEd LGU total) | |
| Hospital beds | A / M | exact | Weak (lumpy: one hospital) | Fair | use access (beds within X km) rather than beds per barangay |
| Road km by class or jurisdiction | N | by geometry | Fair (needs a split by barangay) | **Good** | surface is unknown for most km (La Carlota 78%), so "paved share" is not rankable |
| Trips, inbound commuters | N (model) | model | Weak | Fair | uncalibrated model |
| Land cover shares, tree cover | N | area-weighted | **Good** | **Good** | |
| Typology | N | n/a | label only | n/a | |

Since 2026-12-04 the app applies this by native unit (`data-audit.md` section 3): top-down figures are not shown
below their native unit at all, and every figure rolls up to congressional districts and utility areas.

Short version:
- **Barangay indicators:**
  - counts that come from data that really varies by place: census residents and growth, age, buildings, new
    construction, surge and dark-building exposure, zonal value, cropland, land cover;
  - plus jobs location as a modelled extra.
- **LGU only:** poverty, water, sanitation, enrolment, road km, sector mix. These are LGU tables. Their barangay values are spreads.
- **Never rank barangays** on poverty, water, sanitation, vehicles, households, farm jobs per ha or the
  industry/services split.
- **Show but do not rank LGUs** on jobs per resident and kWh per resident. They mostly reflect the method.

## 6. Roll-up leaks found and fixed (2026-12-02)
- **Schools and hospitals in neighbouring LGUs.** `building_pois.json` covers the LGU's bounding box plus a margin,
  and `estimate_facility_capacity.py` counted every school in it. Schools in neighbouring LGUs took a share of this
  LGU's DepEd enrolment, and had no barangay (Bacolod: 30,120 pupils outside the city). Hospital POIs had the same
  problem. Now only buildings inside the LGU count: a barangay from the building table, else the barangay polygon
  containing the centre.
- **Two schools on one main building.** For example, an elementary and a high school sharing a campus. The second
  overwrote the first in the output, so the school list fell 0.3–6% short of the LGU total. They are now merged.
  For all 32 places, schools now sum to the DepEd LGU total and barangays sum to the schools (rounding aside);
  hospital beds sum exactly.
- **Bacolod "Unassigned 2".** This zone of the calibrated network (0.33 km² between barangay outlines) held 603
  building jobs outside every barangay. `build_barangay_employment.py` now gives zones that are not barangays to the
  nearest barangay (Villamonte), recorded in `zones_reassigned`. Barangays now hold 277,000 of 277,000 jobs.
- **Side effect:** Kabankalan's "Inapoy Community Primary Hospital" no longer matches. Its earlier match was a
  hospital outside the LGU.
- **Not redone:** the `network` stage reads school enrolment for campus zones (`campus_zones.py`) but does not list
  `facility_capacity.json` as an input. The networks keep the enrolment they were built with until their next rebuild.

## 7. The registry
`src/indicators/registry.ts` holds 10 lenses and 44 indicators. Each indicator records:
- `lens`, `kind` (M / E / A / N) and `rollup` (sum, ratio, weighted mean, share);
- `levels` and `rankAt`, which follow section 5;
- `direction` (1 higher is better, -1 lower is better, 0 neither);
- `tier` (A published / B derived / C modelled), plus `source` and `note`.

Values come from the report unit model (`src/reports/units.ts`). There, barangays hold additive counts, LGUs and the
province are sums, and every ratio is a ratio of sums. The unit model also carries:
- households and their poverty, car, water and sanitation counts, pupils, beds, 2020 population, and MWh per
  barangay (`_region/power_use.json`);
- LGU-only extras: road km and bridges (`_region/road_inventory_index.json`), and trips in and out
  (`_region/travel_model_lgu_flows.json`).

`rankIndicator` returns no rank where `rankAt` excludes the level. `src/__tests__/indicators.test.ts` checks the
following on the built data:
- sums tie from barangay to LGU to province;
- residents equal the 2024 census;
- pupils, beds and MWh tie to the LGU files;
- trips in equal trips out.

The MWh check found a fourth leak. The `power-use` stage weighted every building in the LGU's tiles, including about
300 m of each neighbour (Bacolod: 203,517 buildings against 160,807 in the city). That spread the utility's sales over
other LGUs' buildings. The stage now uses the population table's buildings and barangays.
