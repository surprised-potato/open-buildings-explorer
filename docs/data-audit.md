# Data audit: top down or bottom up

Status: audit of the data as built on 2026-12-03. It complements `data-taxonomy.md`. That doc asks what a value
*means* on a building (measured, estimated, allocated, not per building). This one asks **where each dataset was
acquired and which way it travels**:

- **Top down (↓).** Published for a large unit (region, province, utility, LGU, barangay), then split onto smaller
  units by a weight. Only the published total is a fact. Everything below it shows the weight.
- **Bottom up (↑).** Observed on pixels, cells, points, road edges or footprints, then assigned to buildings or land
  and summed to barangay and LGU. Each level is a real aggregate of what was observed.
- **Hybrid (↕).** A published total fixes how much there is, and bottom-up data decides where it goes. For example,
  census residents are spread over buildings using WorldPop and floor area.
- **Rule (·).** Neither: computed per building from its own attributes and assumed constants, with no control
  total. Sums go up, but only what the rule put in comes out.

## 1. The audit table

"Native unit" is the smallest unit the source publishes. Below it, values are spread. Above it, they are
summed.

### People and households

| Data | Source | Native unit | Direction | How it moves | Building | Barangay | LGU |
|---|---|---|---|---|---|---|---|
| Residents, census-matched (default) | PSA 2024 POPCEN | **barangay** | ↓ to buildings, ↑ to LGU | barangay count × home weight (residential floor area × WorldPop density) | spread | **fact** | **fact** (sum) |
| Residents, WorldPop (alternative) | WorldPop Global2 R2025A 2020, 100 m constrained | **100 m cell** | ↑ (see the note below) | cell people split by home weight, summed up | spread within a cell | aggregate | aggregate |
| Population 2020, growth | PSA 2020 CPH, 2024 POPCEN | barangay | ↑ to LGU | barangay counts | n/a | fact | fact |
| Age bands | PSA 2020 CPH single-year ages | barangay (2020 shape) + **province** (2024 shift) | ↓ | 2020 barangay shape, shifted by the province's 2024 age table, scaled to the 2024 barangay total | copy of the barangay | partly fact (the 2020 shape) | sum |
| Households | NOSEPT 2022 household size | **LGU** | ↓ | residents ÷ LGU household size | spread | spread | derived |
| Poverty incidence | PSA 2018 small-area estimates (NOSEPT 2.3C) | **LGU** | ↓ | LGU mean, tilted by zonal-value rank | spread | spread (tilt) | **fact** |
| Piped water, basic sanitation | NOSEPT 13.6, 8.13A | **LGU** | ↓ | LGU mean, tilted by density rank | spread | spread (tilt) | **fact** |
| Cars, motorcycles, no-vehicle households | LTO 2021 (NOSEPT 12.1–12.3) | **province** | ↓↓ | province registrations → LGUs by income (from poverty) → buildings by zonal-value tilt | spread | spread | spread (model) |

### Work, schools and health

| Data | Source | Native unit | Direction | How it moves | Building | Barangay | LGU |
|---|---|---|---|---|---|---|---|
| Employed residents | PSA LFS 2024P | **control area** (Bacolod; rest of province) | ↓ | control × LGU share of residents aged 15+ | n/a | n/a | spread |
| Jobs by sector | LFS, GRDP shares (Table 17.1), NOSEPT 5.3 registered jobs | province, LGU (registered) | ↕ | raked to province and LGU margins, then placed by floor area × class and cropland | spread | spread (where jobs sit is bottom up) | spread with a registered-jobs margin |
| Farm and fishing jobs | as above + WorldCover cropland | LGU total; 250 m cell placement | ↕ | LGU farm jobs ÷ cropland ha → cells | n/a | spread by ha | spread |
| School enrolment | DepEd via NOSEPT 9.3 | **LGU × level** | ↓ | split over schools teaching the level by √floor area | spread to schools | sum of schools | **fact** |
| Hospital beds | NOSEPT 8.14 / 8.10A hospital list | **hospital** (point) | ↑ | matched to hospital POIs by name, typical beds where missing | fact or assumed | sum | sum |
| Trip production by purpose | JICA Metro Cebu 2014 rates (another city) × age bands | rate per person × **barangay** ages | ↓ (borrowed rate) | rates × barangay age bands, calibrated to a 48/35/17 split | n/a | model | model |

### Buildings, land and hazards

| Data | Source | Native unit | Direction | How it moves | Building | Barangay | LGU |
|---|---|---|---|---|---|---|---|
| Footprints, count, area | Overture buildings | **footprint** | ↑ | counted and summed | **fact** | aggregate | aggregate |
| Year first seen, new sites | Google Open Buildings 2.5D Temporal | **4 m pixel** | ↑ | sampled at the footprint | **fact** (proxy) | aggregate | aggregate |
| Building class | Overture / OSM / POI evidence, rules, random forest | footprint | · (3.5% evidence, rest inferred) | per building | rule | count by class | count by class |
| Height, floors, floor area | Overture / Open Buildings 2.5D where matched, else rules | footprint | · (99.7% estimated) | per building | rule | sum | sum |
| Storm-surge band | Project NOAH polygons | **polygon** | ↑ | overlay at the footprint | **fact** | aggregate | aggregate |
| Low-lying (under 3 m) | Copernicus DEM 30 m | **30 m pixel** | ↑ | sampled at the footprint | fact (coarse) | aggregate | aggregate |
| Electricity class, dark buildings | HREA 2020 (VIIRS) | **30 m pixel** (downscaled from about 500 m) | ↑ | sampled at the footprint | fact (proxy) | aggregate | aggregate |
| Lit share by year 2013–2020 | HREA | pixel → barangay | ↑ | barangay only | n/a | aggregate | aggregate |
| BIR zonal value (₱/m²) | BIR department orders 2023 | **street segment** | ↑ (inherited) | nearest matching street, then median | inherited | median | median |
| Land and structure value | zonal value × assumed lot; floor area × assumed cost | footprint | · | per building | rule | sum | sum |
| POIs, campuses | OSM, Overture, Foursquare | **point / polygon** | ↑ | on the footprint | **fact** (uneven coverage) | count | count |
| Land cover shares | ESA WorldCover 2021 | **10 m pixel** | ↑ | area-weighted | n/a | aggregate | aggregate |
| Cropland ha | WorldCover class 40 | 10 m → 250 m cell | ↑ | summed by cell | n/a | aggregate | aggregate |
| Barangay typology | k-means on bottom-up features | barangay | ↑ (derived) | label | n/a | label | n/a |

### Infrastructure and energy

| Data | Source | Native unit | Direction | How it moves | Building | Barangay | LGU |
|---|---|---|---|---|---|---|---|
| Roads, bridges, lanes | OSM (Geofabrik), Overture | **road edge** | ↑ | summed by geometry | n/a | (not split yet) | aggregate |
| Signals, stops, transit routes | OSM | point / line | ↑ | counted | n/a | count | count |
| Electricity use (kWh) | Utility sales by class (NOSEPT 13.2, NONECO PSPP) | **utility × class** | ↓ | utility → LGUs → buildings by residents or floor area × intensity, off where HREA is dark | spread | spread | spread (Fair) |
| Power plants, projects | DOE lists, WRI, OSM | **point** | ↑ | placed | n/a | n/a | count, MW |
| Trips, flows, congestion | Travel model (network ↑, demand ↓) | zone, OD pair | ↕ | model output | n/a | model | model |
| Election results 2010–2025 | COMELEC via OpenHalalan | **city or municipality** (canvass) | ↑ by race | votes summed to districts and the province; a race is whole at its jurisdiction (LGU for mayor, district for the House, province for governor); national races stay partial | n/a | the LGU's results | **fact**; districts and province sums |
| Election results 2025 by barangay, turnout | COMELEC election returns (precinct CSVs via klescosia/ph-elections2025; return headers from 2025electionresults.comelec.gov.ph) | **clustered precinct** → barangay | ↑ | barangays are exact sums of their precincts; LGU sums equal the canvass in every race; turnout = Σ voted ÷ Σ registered | n/a (not spread to buildings) | the barangay's own results | **fact**; sums upward. Love Negros affiliation: **curated** from news reports |
| Terrain, watershed, rainfall | FABDEM, GEDTM-30, Copernicus DEM, ERA5-Land | pixel / grid | ↑ | not rolled to barangays | n/a | n/a | n/a |

## 2. Population: census vs WorldPop

Census-matched residents are top down. PSA counts each **barangay** and we spread that count over its homes.
The barangay and LGU totals are exact by construction (province 3,305,264).

WorldPop is bottom up *for us*: we take its 100 m cells and sum them. But WorldPop is itself a top-down model: it
spreads official admin-level totals over pixels using covariates (settlement footprints, night lights, roads). The
data shows exactly that:

| Level | WorldPop vs PSA 2024 |
|---|---|
| Province | 3,290,131 vs 3,305,264 (−0.5%) |
| LGU (32) | −10% (Salvador Benedicto) to +4% (Victorias); 24 of 32 within ±3%, 29 within ±5% |
| Barangay (617) | median +1%, but 10th percentile −35% and 90th +96%; **271 differ by more than 25%, 141 by more than 50%** |

WorldPop's LGU totals are inherited from the same kind of official counts, so it adds no independent information at
LGU level. Within an LGU, its split follows its covariates, not barangay counts. Where it disagrees with the
census by barangay, the census is the count. WorldPop is better used for the split **inside** a barangay, which is
how the default estimate uses it: since 2026-12-04 each barangay's census total is split over its 100 m cells in
WorldPop's proportions (`POP_GRID_BLEND = 1`), then within a cell by home floor area. Before, the grid had half
weight against floor area. Barangay totals are the census either way.

## 3. What this means for indicators and rankings

The rule, applied in `src/indicators/registry.ts` (`native`, `flow`, `levels`, `rankAt`) since 2026-12-04:

1. **Bottom-up data goes onto buildings** and is summed upward.
2. **Top-down data stays at its native unit.** It is not shown, mapped or ranked below it. A smaller unit shows the
   containing unit's figure, labelled as that unit's ("Hinigaran (LGU): 23%").
3. **Everything rolls up** from its native unit to every larger one and is ranked there: LGUs, the 7 congressional
   districts (Bacolod lone + 1st–6th) and the 3 electric cooperative areas (CENECO, NOCECO, NONECO). Both groupings
   partition the LGUs (`src/indicators/groupings.ts`). Counts add up, rates are ratios of the sums, shares are
   weighted by households or residents.

| Native unit of the source | Barangay | LGU | District, utility area | Examples |
|---|---|---|---|---|
| Pixel, footprint, point, edge (↑) | shown, ranked | shown, ranked | shown, ranked | buildings, new construction, surge, dark buildings, land cover, cropland, zonal value, POIs, beds; roads from LGU up |
| Barangay (census) | shown, ranked | shown, ranked | shown, ranked | residents, growth, age |
| LGU table (↓) | the LGU's figure | shown, ranked | shown, ranked | poverty, water, sanitation, enrolment |
| Utility (↓) | the utility's figure | the utility's figure | utility areas: shown, ranked | electricity sales, kWh per resident |
| Province (↓) | the province's figure | the province's figure | the province's figure | vehicle registrations |
| Rule (·) | with care | with care | with care | floor area, property value |
| Hybrid (↕) | location only (jobs) | with care | with care | jobs, farm jobs, households; trips at LGU only |

Where this shows in the app:
- **Rankings:** LGUs, districts or utility areas.
- **Inspector Lenses tab:** a "Published for a larger area" block.
- **Building inspector:** an "Area figures" section; there are no per-building poverty, car, water or kWh values.
- **Lens map:** an indicator at any of its levels.
- **Heatmap:** only residents, people in dark buildings and beds.

The simulation still reads the spread vehicles and jobs per building as model inputs (car trips start from
car-owning homes; jobs are destinations), but they are not presented as facts about buildings.

Weak spots this audit shows:
- **Nothing measured feeds poverty, water, sanitation or vehicles below the LGU.** The barangay values come from
  zonal-value and density ranks. A barangay-level source (PSA small-area estimates at barangay, Listahanan, CBMS)
  would turn these from ↓ into real barangay facts.
- **Age has only a province-level 2024 shift.** The barangay differences are 2020's. PSA 2024 age by barangay would fix
  this when it is published.
- **Jobs have no count below the province.** Registered jobs (NOSEPT 5.3) are the only LGU margin. The PSA
  establishment list or business-permit counts by LGU would add a bottom-up check.
- **Trip rates are borrowed from Metro Cebu.** No local survey or traffic counts.
- **kWh is spread from utility sales.** Barangay or feeder sales from CENECO, NOCECO and NONECO would replace the
  spread.
