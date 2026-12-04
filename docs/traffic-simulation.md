# The Traffic Simulation

How the Digital Twin simulates traffic, told in the order it was built:

1. [Barangay-based zoning](#1-barangay-based-zoning)
2. [Building-based zones](#2-building-based-zones-trip-ends-at-buildings), and
   [how barangay demand reaches each building](#2b-from-barangay-demand-to-building-demand-psa-worldpop-nosept)
3. [Campus zones](#3-campus-zones)
4. [The road inventory](#4-the-road-inventory)
5. [The province travel model](#5-the-province-travel-model-where-the-trips-come-from)
6. [The simulation](#6-the-simulation)
7. [Road edits and junction controls](#7-road-edits-and-junction-controls-the-traffic-view)
8. [Rebuilding and testing](#8-rebuilding-and-testing)
9. [Known limits](#9-known-limits)
10. [Appendix: file formats and constants](#appendix-file-formats-and-constants)

Each chapter starts with a short summary in plain language: **What it does** and **Why**. The technical part
follows, with sources, method, files and commands, for anyone who maintains or checks the model. Figures quoted
are from the published data on 2026-12-01 unless marked otherwise.

## 0. Overview

```mermaid
flowchart LR
  subgraph Sources
    OSM[OpenStreetMap<br/>Geofabrik extract]
    OVT[Overture buildings<br/>and places]
    PSA[PSA 2024 census<br/>barangay population, age bands]
    WP[WorldPop 2020<br/>100 m grid]
    NOS[NOSEPT 2022<br/>provincial tables]
  end
  OSM --> NET[Road network<br/>and barangay zones<br/>build_road_network.py]
  PSA --> NET
  OVT --> BLD[Building weights<br/>and residents]
  WP --> BLD
  NOS --> SOC[Households, vehicles,<br/>schools per building]
  BLD --> SOC
  OSM --> CAM[Campus zones<br/>build_campuses.py]
  CAM --> NET
  OSM --> INV[Road inventory<br/>lanes and capacity]
  INV --> NET
  NET --> TM[Province travel model<br/>scripts/model]
  SOC --> TM
  NET --> EXP[Browser files<br/>export_trafficsim_network.py]
  BLD --> EXP
  TM --> DM[Trips per LGU<br/>demand_od.bin]
  EXP --> SIM[Browser simulation<br/>lanes, signals, give-way]
  DM --> SIM
  SOC --> SIM
  SIM --> TV[Traffic view<br/>live road and junction edits]
```

**What it does.** For each of the 32 LGUs in Negros Occidental, the pipeline builds:
- a road network;
- zones: barangays, plus campuses such as universities, malls, hospitals and sugar mills;
- an estimate of who lives and works in every building.

A province-wide travel model works out how many trips go between zones each hour and by which mode. The browser
then turns those trips into individual vehicles and walkers. The vehicles drive lane by lane, stop at signals and
give way at junctions. In the Traffic view you can close roads, change lanes and directions, or change how a
junction is controlled, and watch traffic respond while the simulation runs.

**Why.** The aim is to see how a city's traffic responds to a change before it is made. Each layer exists
because the one before it was too coarse. Barangay centroids put all trips at one point. Buildings put them
where people actually live and work. Campuses stop a university's students being counted in its barangay. The
road inventory gives every road real lanes and capacities. The lane-level simulation makes junction rules visible.

**Places.**
- **Bacolod** runs on its own calibrated network, which came from the author's earlier trafficsim project. It has
  14,480 nodes, 37,549 edges, 62 barangay zones and 67 campus zones.
- **The other 31 LGUs** are built the same way from OpenStreetMap with Bacolod as the reference. Bago, for
  example, has 24 barangay zones and 4 campus zones.

**Glossary**

| Term | Meaning here |
|---|---|
| Zone | An origin or destination area of the travel model: a barangay, a campus, or (in the province model) an LGU boundary gateway |
| Gateway | A road node where a trip to or from another LGU enters or leaves this LGU's network |
| Node / edge | A point / one direction of travel between two nodes in the simulation network (`mobility_network.bin`) |
| Segment | One piece of road in the road inventory (`road_inventory.json`); a two-way segment links to two edges |
| Approach / exit | An edge ending at / starting from a junction |
| Movement | An approach and the exit it takes (straight on, right, left, U-turn) |
| PCU | Passenger car unit: a car counts 1, a motorcycle 0.4, a tricycle 0.6, a jeepney 2.0 |
| V/C | Volume over capacity of an edge; above 0.85 the edge is "jammed" in the figures |
| Agent | One simulated traveller or vehicle, standing for one or more real ones (the sample scale) |

---

## 1. Barangay-based zoning

![Bacolod's barangays coloured by population density, one barangay selected in the inspector](img/traffic/01-barangay-zones.png)
*Barangays are the first zones: every trip starts and ends in one of them.*

**What it does.** Every barangay is a zone. Its population comes from the 2024 census (PSA POPCEN) and its jobs, school seats
and shops from mapped buildings and places. A census-based rate says how many trips its residents make each day
and for what purpose: work, school or other.

**Why.** Barangays are the smallest unit with official population and age figures, and every planning office
already uses them.

### Sources and method

- **Zone outlines.** The outlines are our barangay boundaries (`boundaries.geojson`), checked against PSA names,
  with hand fixes in `overrides/<place>/` applied by [`apply_boundary_overrides.py`](../scripts/apply_boundary_overrides.py).
  [`build_road_network.py`](../scripts/build_road_network.py) makes one zone per barangay and drives the vendored
  trafficsim code ([`vendor/trafficsim/`](../vendor/trafficsim/README.md)) headlessly.
- **Zone population.** Population comes from `barangay_demographics.json` (PSA 2024 POPCEN totals with the 2020 CPH age shape shifted to 2024, parsed by
  [`parse_psa_age_sex.py`](../scripts/parse_psa_age_sex.py)).
- **Jobs, students and commerce.** These come from the trafficsim economy model: OSM and Overture points of interest
  and activity buildings counted inside each zone (`economy.count_by_zone`, `economy.floor_by_zone`). Places
  without their own labour-force figure use Bacolod's ratios: 0.463 jobs and 0.259 school seats per resident.
  Each place's `build/<place>/network_report.json` records this.
- **Zone hub.** Each zone has a hub: the road node inside it that scores best on
  `max speed + 4 × degree + 20 (if tricycles may use it) − 25 × km from the centroid`
  (`hub_score` in [`export_trafficsim_network.py`](../scripts/export_trafficsim_network.py)). Shortest-path trees
  from and to every hub, one for each routing profile (motorised, tricycle, walk), give every trip a route without
  a search at run time.
- **Trip production.** [`build_barangay_demand.py`](../scripts/build_barangay_demand.py) multiplies each age band by
  the JICA Metro Cebu 2014 household survey trip rates (Table 1.5.5):

  | Age band | 0–4 | 5–14 | 15–24 | 25–59 | 60+ |
  |---|---|---|---|---|---|
  | Trips per person per day | 0.10 | 3.195 | 3.76 | 3.436 | 1.375 |

  It splits them into home-work, home-school and home-other with an assumed age-to-purpose matrix. It then scales
  each purpose so the city matches the calibrated purpose shares: 48% / 35% / 17%.
- **Area types.** [`classify_barangays.py`](../scripts/classify_barangays.py) groups barangays into area types (k-means on urban
  form, POIs, age and jobs). The type labels them in the UI and sets default lane widths and side friction in the
  road model.
- **Mode constants.** These start from Bacolod's calibrated state and are re-fitted per place, so the mode shares hit
  the same targets (walk 18%, motorcycle 25%, tricycle 10%, car 14%, jeepney / bus 33%).

### What the browser gets

`public/data/<place>/mobility_zones.json`, one record per zone:

| Field | Meaning |
|---|---|
| `id`, `name`, `centroid`, `hub_node` | Identity and hub |
| `pop`, `jobs`, `students`, `commerce` | Size of the zone for each role |
| `prod`, `purpose_mix`, `area_type` | Trips produced per purpose, and the barangay's area type |
| `access_nodes`, `access_spurs` | Up to 32 road nodes per role where buildings join the network (chapter 2) |
| `bldg_attr`, `bldg_centroid` | Summed building weights and weighted centroid per role (chapter 2) |
| `kind`, `parent`, `campus_id`, `category` | Campus zones only (chapter 3) |

The file also carries the mode table (logit constants, cost per km, occupancy, PCU), the purposes, and the
population-grid statistics (chapter 2b).

---

## 2. Building-based zones (trip ends at buildings)

![Buildings in central Bacolod coloured by estimated residents; offices, malls and schools stay grey](img/traffic/02-building-residents-psa.png)
*Each building carries a home, work, school and other weight. Here the home side: estimated residents per
building, with grey for buildings nobody lives in. Trips start and end at buildings, not at the barangay centre.*

**What it does.** Inside a zone, each trip picks an actual building for each end: a house for the home end, an
office or shop for work, a school for school. How likely each building is to be picked depends on its size, its
type and what is inside it. Each building joins the road network at its nearest road node.

**Why.** With one point per barangay, every trip in a barangay would start on the same street, and traffic would
pile up on the roads around barangay centres. With buildings, trips start where people live and spread over the
local streets as they really do.

### Building weights

[`export_trafficsim_network.py`](../scripts/export_trafficsim_network.py) reads every building footprint from the
place's buildings tiles (Overture / Open Buildings, classified by
[`enrich_osm_buildings.py`](../scripts/enrich_osm_buildings.py) and the building-class model) and the POIs inside
it. `building_role_weights` then gives four weights, all proportional to the floor-area proxy `w`:

| Building | home | work | school | other |
|---|---|---|---|---|
| Residential classes | w | | | |
| Mixed use | 0.45 w | 0.75 w | | 0.85 w |
| Unclassified | 0.15 w (0.02 w with a business POI) | | | 0.02 w |
| Commercial, industrial | | w | | |
| Civic, education, health | | 0.5 w | | |
| School class or education POI | | +0.35 w | w (1.5 w with the POI) | |
| Shops, food, worship, leisure POIs | | | | 1.4 w |
| Any work POI | | +0.8 w | | |

`home_allowed` sets the home weight to 0 for buildings nobody lives in: a government office, market, mall, bank,
school or church inside (or an OSM POI within 3 m), mixed-use footprints of 1,000 m² or more, and other
non-apartment footprints of 3,000 m² or more. The rule is relaxed only if a barangay would otherwise have no homes
at all. The home weight is then multiplied by the WorldPop `home_factor` (chapter 2b).

### Fields and fishing: work destinations that are not buildings

Farm and fishing work happens away from buildings. Where the network stage loaded `employment.json`
([`build_employment.py`](../scripts/build_employment.py), method in
[employment-methodology.md](employment-methodology.md)), each barangay zone carries its agriculture and fishing jobs
as `jobs_fixed`. `economy.allocate` adds `jobs_fixed` to the zone's building-based jobs, and campus zones take
their share from building jobs only.

The export then adds one work destination per 250 m cropland cell and per shore cell
([`build_cropland.py`](../scripts/build_cropland.py)), with class `cropland` or `fishing`, work weight only, and no
building id. In zones that hold such cells, `scale_zone_work` rescales the building work weights so that a zone's
work trips split between buildings and fields as its jobs do (zone jobs − field jobs : field jobs), capped at the
u16 weight limit. Zones without fields keep their weights unchanged. Places whose network state has no `jobs_fixed`
(Bacolod's calibrated state) get no field destinations. The population stage skips these rows because they have no
building id.

### Joining buildings to roads

`build_zones_and_trees` gives each building to the zone whose outline contains it; campus zones claim their own
buildings first (chapter 3). The building joins the network at the nearest road node inside the zone, or the
nearest one anywhere when the zone has none. Per zone and role, up to 32 such nodes (`MAX_ACCESS_NODES_PER_ROLE`)
become the zone's access nodes, weighted by the buildings behind them. The route from a building to its hub follows
the to-hub tree (`toHubNextEdge`), and the route from the hub on follows the from-hub tree (`fromHubPrevEdge`).
These are loop-trimmed so a trip never drives out to its hub and back. In the browser,
[`assembleLoopTrimmedRoute`](../src/sim/mobility/network.ts) joins the pieces.

Files: `mobility_buildings.bin` (each building's id, zone, road node and four weights, scaled by 64) and
`mobility_network.bin` (format in the [appendix](#appendix-file-formats-and-constants)).

### 2b. From barangay demand to building demand (PSA, WorldPop, NOSEPT)

![The same blocks coloured by residents: left, census totals spread by building weight; right, WorldPop's own estimate](img/traffic/02b-residents-psa-vs-worldpop.png)
*Residents per building. Left: census totals spread by building weight, with WorldPop shifting people inside each
barangay; this is what the simulation uses. Right: WorldPop's own estimate, for comparison. In these blocks the
census-based estimate has more high-density (yellow) buildings; WorldPop spreads people more evenly.*

![Buildings coloured by estimated car-owning households](img/traffic/04-building-vehicles.png)
![Buildings coloured by estimated poverty likelihood](img/traffic/05-building-poverty.png)
*NOSEPT 2022 vehicle registrations and poverty incidence spread over buildings. Car trips start from the
car-owning ones.*

**What it does.** The census counts people per barangay, not per house, so the pipeline estimates each building's
share:
- **Residents:** spread by building size and type, then adjusted with the WorldPop satellite-based population map
  so that dense parts of a barangay get more.
- **Households, vehicles and income:** the provincial socio-economic profile (NOSEPT 2022) gives these per
  municipality. They are spread to buildings by land value and residents.
- **School seats:** DepEd enrolment is spread over the schools.

Car trips then start from the buildings most likely to own a car. Every barangay and LGU total still matches its
official figure; only the split inside it is modelled.

**Why.**
- **Residents:** without WorldPop, a large dense block and a small one with the same footprint area would get the
  same residents.
- **Vehicles:** without NOSEPT, car trips would start from every house equally, which puts too many cars in poor
  neighbourhoods and too few in subdivisions.

```mermaid
flowchart TD
  A[PSA 2024: population<br/>and age bands per barangay] --> R
  W[WorldPop 2020<br/>100 m grid] --> F[home_factor per building<br/>density vs barangay mean,<br/>blend 1, clip 0.05 to 20]
  B[Building footprints,<br/>classes, POIs] --> H[home weight<br/>building_role_weights]
  F --> H
  H --> R[Residents per building<br/>= barangay pop x home weight / barangay total<br/>building_population.bin]
  N[NOSEPT 2022 tables:<br/>households, poverty, LTO vehicles,<br/>water, sanitation, enrolment, hospitals] --> S
  Z[BIR zonal values<br/>per building] --> S
  R --> S[Households, vehicles, poverty per building<br/>building_socio.bin]
  N --> FC[Enrolment per school,<br/>beds per hospital<br/>facility_capacity.json]
  S --> TM[Travel model:<br/>ownership segments per barangay,<br/>school trips by enrolment]
  FC --> TM
  TM --> OD[Zone-to-zone trips<br/>demand_od.bin]
  OD --> BR[Browser: home end picked<br/>by home weight, or by cars /<br/>motorcycles for those modes]
  S --> BR
  H --> BR
```

#### Step 1: residents per building (PSA + WorldPop)

[`estimate_building_population.py`](../scripts/estimate_building_population.py) spreads each barangay's PSA 2024
population over its buildings in proportion to their home weight (dasymetric mapping):

`residents(b) = population(barangay) × home_weight(b) / Σ home_weight(barangay)`

The home weight already includes the WorldPop adjustment from `population_home_factors`
([`export_trafficsim_network.py`](../scripts/export_trafficsim_network.py)), which works like this:

1. WorldPop 2020 (constrained, 100 m) is clipped to the place. Each cell's people are rescaled so each barangay's
   cells add up to its PSA total.
2. For each cell, compute people per unit of home weight, and compare it with the barangay's average.
3. The ratio is clipped to 0.05–20 (`POP_FACTOR_CLIP`) as a guard against one extreme cell and set as each
   building's `home_factor` (`POP_GRID_BLEND = 1`, since 2026-12-04; it was 0.5 with a 0.2–5 clip): each
   barangay's census total is split over its cells in WorldPop's proportions, then within a cell by floor area.

People move only between cells of the same barangay, so barangay totals stay PSA's. For Bacolod the factor ranges
from 0.6 to 3.0 with a mean of 1.0. 6% of WorldPop's people sit in cells with no building and are not placed.
Bacolod's PSA total is 600,783; WorldPop's own total for the city is about 603,700 (`population_grid` in
`mobility_zones.json`).

A second estimate, `building_population_worldpop.bin`, keeps WorldPop's own totals: each cell's people are split
among the buildings in it. It is there for comparison (the residents colour mode can switch between the two: `ps=wp`
in the URL); the simulation uses the census-based one.

Outputs: `building_population.bin` (residents ×10 per building, sorted by building id),
`building_population.json` (per-barangay totals, age shares, method). Barangay totals match PSA (Bacolod:
600,783 placed, 0 unplaced). Summing the stored per-building values gives each barangay's census figure to within
0.2%; the difference is the 0.1-resident rounding in the file.

#### Step 2: households, vehicles and income (NOSEPT 2022)

[`extract_nosept.py`](../scripts/extract_nosept.py) reads the tables we use from the Negros Occidental
Socio-Economic Profile 2022 PDFs into `config/demographics/nosept_2022.json`. Every value keeps its table number,
and anything that fails a cross-check is dropped rather than guessed. Bacolod, a highly urbanised city, is missing
from most tables. Its values are in `nosept_2022_overrides.json`, each with a source or an "assumed" flag.

[`estimate_building_socio.py`](../scripts/estimate_building_socio.py) then spreads them over buildings:

| Quantity | Source table | Spread to buildings by |
|---|---|---|
| Households | 1.6A household size by LGU | residents / household size |
| Income rank | BIR zonal value of the building (`building_zonal.bin`) | household-weighted percentile within the LGU |
| Poverty | 2.3C small-area poverty incidence 2018 | logistic in income rank, constant fitted so the LGU mean matches |
| Cars, motorcycles | 12.1–12.3 LTO private registrations 2021 (province) | to LGUs by households × income^elasticity (cars 2.0, motorcycles 0.667); inside an LGU by households × exp(slope × rank) |
| Ownership segments | expected vehicles per household | Poisson split: no vehicle / motorcycle only / car |
| Piped water, sanitation | 13.6, 8.13A | logistic in the barangay's density rank, fitted per LGU |

The province had 68,433 private cars and 98,851 private motorcycles in 2021. The model puts:
- **Bacolod:** 27,206 cars and 25,071 motorcycles; 16.2% of households own a car, 12.6% a motorcycle only, 71.2%
  no vehicle.
- **Bago:** 8.3% / 11.1% / 80.6%.

Figures are in `public/data/_region/building_socio_summary.json`.

Output: `building_socio.bin` (households, cars, motorcycles, poverty and the ownership shares per building) and
`building_socio.json` (sums, parameters, every assumption). The per-building values add back up to the LGU
totals. Bacolod: 150,269 households against 150,201, 27,205 cars against 27,206, 25,073 motorcycles against 25,071.
The small differences are rounding in the stored values.

#### Step 3: schools and hospitals (NOSEPT)

[`estimate_facility_capacity.py`](../scripts/estimate_facility_capacity.py) groups education POIs into schools by name and
reads their levels from the name ("Elementary", "National High School", "Integrated"…). It then splits each LGU's
DepEd enrolment (Tables 9.3A–E) over the schools teaching that level by √floor area, capped at 4,000 m². Where an
LGU has no usable figure (and for Bacolod, a separate schools division), it uses the school-age population times the
median enrolment ratio, flagged. Hospitals come from Table 8.14, with beds from 8.10A. Output:
`facility_capacity.json`. Bacolod has 285 schools with 134,402 students, and 6 listed hospitals with 2,375 beds.

#### Step 4: into the travel model

[`scripts/model/household.py`](../scripts/model/household.py) gives each barangay its ownership-segment shares from
`building_socio.json`. The mode-choice model uses them, so a barangay with more car owners makes more car trips.
[`generation.py`](../scripts/model/generation.py) shares basic-education trips across LGUs by DepEd enrolment and
puts school attractions at the schools. The airport and passenger ports become special attractions (Tables 12.9,
12.16A). The result is the zone-to-zone matrix of chapter 5.

#### Step 5: back down to buildings in the browser

[`src/sim/mobility/demand.ts`](../src/sim/mobility/demand.ts) draws each trip's zones from the matrix, then a
building at each end:
- **Home end of a car or motorcycle trip:** drawn in proportion to the building's estimated cars or motorcycles
  (`sampleHomeBuilding`, from `building_socio.bin`). Only buildings that have a home weight count.
- **Home end of any other trip:** drawn by home weight (`sampleBuilding`).
- **Work, school or other end:** drawn by that role's weight. A campus zone's buildings are its own.

The vehicle then drives from that building's road node, along the hub trees or a re-planned route.

#### What is counted and what is estimated

| Exact (matches the source) | Modelled (an estimate) |
|---|---|
| Barangay population and age bands (PSA 2024; age shape from 2020) | Residents of an individual building |
| LGU households and household size, poverty incidence, water and sanitation shares (NOSEPT) | Which buildings are poorer, own cars, have piped water |
| Province vehicle registrations (LTO 2021) | Their split over LGUs and buildings |
| LGU enrolment by level (DepEd) | Enrolment of an individual school |

Each output JSON lists its assumptions. The building-level figures are also building colour modes
(Residents, Vehicles, Poverty, …) and the Household & Facility heatmap, so they can be checked on the map.

---

## 3. Campus zones

![University of St. La Salle as a campus zone, with its buildings and the campus inspector](img/traffic/06-campuses.png)
*A campus is a zone of its own: it attracts trips, its buildings belong to it, and its barangay no longer counts
them.*

**What it does.** Large places that draw many people become zones of their own: colleges and universities,
malls, sugar mills, hospitals, and big schools (2,000+ students or 30+ buildings). A campus has no residents. It
takes the students, jobs and shoppers it attracts out of the barangay around it, so nothing is counted twice.

**Why.** A university can hold more students than its barangay has residents. As part of the barangay, its trips
would spread over the barangay's houses. As its own zone, they arrive at the campus gates.

### Method

1. **Finding campuses.** [`build_campuses.py`](../scripts/build_campuses.py), Stage A, reads OSM outlines (school, college,
   university, mall, hospital and mill grounds). It merges overlapping ones and lists the buildings inside each:
   `campuses.geojson`, `campus_labels.geojson`, `campus_members.json`. Stage B (`--candidates`, not published)
   proposes unmapped campuses from building clusters. Hand review goes in `overrides/<place>/campuses.json` (reject,
   accept, rename, recategorise, add or remove buildings). Bacolod has 179 campuses: 121 schools, 26 higher
   education, 21 malls, 10 hospitals and 1 sugar mill.
2. **Choosing zones.** [`campus_zones.py`](../scripts/campus_zones.py) keeps the significant ones: every higher-education
   campus, mall, sugar mill and hospital, plus schools with 2,000+ students or 30+ buildings, up to 2 km². Smaller
   schools stay part of their barangay; every zone adds route trees to the published files.
3. **Moving attractions.**
   - **Students:** the enrolment of the schools on the campus (from `facility_capacity.json`).
   - **Jobs:** the parent's jobs × the campus share of the parent's non-residential floor area.
   - **Commerce:** the parent's commerce × the campus share of its commercial floor area.
   - A campus never takes more than 90% of its parent's jobs or commerce.

   The travel model also moves tertiary-education and regional-service attractions
   ([`generation.py`](../scripts/model/generation.py)). In Bacolod, 67 campus zones took 51,318 jobs and 16,779
   students from their barangays.
4. **Buildings.** The campus zone claims its member buildings before the barangay does (`build_zones_and_trees`), so
   trips to it end at its buildings.

Campus zones carry `kind: "campus"`, `parent`, `campus_id` and `category` in `mobility_zones.json`, and `pop = 0`.

---

## 4. The road inventory

![The road inventory coloured by class, with a road's Details tab in the inspector](img/traffic/07-road-inventory.png)
*Every road segment with its lanes, width, speed, surface, jurisdiction and capacity; each value says whether it
came from OSM, was derived or is a default.*

**What it does.** The inventory lists every road segment in the place with its attributes. It shares its road
splits with the simulation network, so each simulated edge knows its road and each road knows its edges. The
inventory sets each edge's lanes, lane width, side friction (people, stalls and stopping vehicles at the roadside)
and capacity.

**Why.** The first network had one capacity per road class. Real streets differ: a two-lane national road with
market stalls carries much less than the same road through open fields. The lane-level simulation also needs the
number of lanes each way.

### Method

[`build_road_inventory.py`](../scripts/build_road_inventory.py) reads the Geofabrik OSM snapshot (no live queries; see
[`extract_osm_region.py`](../scripts/extract_osm_region.py)):

- **Simulation roads** (motorway to living street, plus urban public service roads chosen by
  [`service_roads.py`](../scripts/service_roads.py)). They are split at junctions by the same rule as the network
  builder, so inventory and simulation agree. Column `sim = 1`.
- **Minor roads** (tracks, driveways, parking aisles, private and rural service roads) are listed for completeness:
  `sim = 0`, no capacity.

Every attribute that is not a tag carries a source code: `osm`, `derived` (computed from other tags) or
`default` (assumed from the class).

[`lanes.py`](../scripts/lanes.py) holds the lane and capacity rules. The inventory, the network build and the
export all use it:

- **Lanes per direction:** `lanes:forward/backward`, else `lanes` (an odd lane on a two-way road is a centre turn
  lane), else width / 3 m, else defaults by class and area type (`config/roads/lane_defaults.json`).
  `overrides/<place>/lanes.json` beats all of these.
- **Capacity:** the Indonesian Highway Capacity Manual (MKJI 1997 / PKJI 2014), the established manual for
  Southeast Asian mixed traffic:
  - urban roads: `C = C0 × FCw × FCsf × FCcs`;
  - interurban roads: `C = C0 × FCw × FCsf`.

  Here C0 is the base capacity, FCw the width factor, FCsf side friction (very low to very high), and FCcs city
  size. A two-lane undivided urban road has C0 = 2,900 pcu/h in total; divided or one-way roads have 1,650 pcu/h
  per lane.
- **Signal saturation flow:** `S0 = 600 × effective approach width` (pcu/h of green), here per lane.

Applying this to Bacolod's network raised the mean edge capacity from 918 to 1,140 pcu/h (`network_report.json`).

### Outputs (`public/data/<place>/`)

| File | Content |
|---|---|
| `road_inventory.pmtiles` | One line per segment with every attribute (the Road inventory map layer) |
| `road_inventory.json` | Columnar segment table; km by class, surface, jurisdiction and barangay; bridges; data gaps |
| `road_junctions.geojson` | Junctions with 3+ legs: control (signal, roundabout, none), source, top road class, simulation node |
| `mobility_edge_inventory.json` | For each simulation edge: its segment and direction (+1 along the OSM way, −1 against) |

[`build_all_road_inventories.py`](../scripts/build_all_road_inventories.py) builds all 32 LGUs and a QA table
(`_region/road_inventory_index.json`). Bacolod has 23,294 segments and 2,009 km of road, of which 1,585 km is
simulated, 136 bridges and 107 km of one-way road.

---

## 5. The province travel model (where the trips come from)

![The national road at Bago's northern end, near the Bacolod boundary, with two signalised junctions and lane-level traffic](img/traffic/08-bago-gateway.png)
*The national road at Bago's northern end, near the boundary with Bacolod. Trips between the two cities enter
and leave Bago's network at a gateway on this road. Bago–Bacolod is the largest flow between LGUs: 58,268 trips a
day towards Bacolod.*

**What it does.** One four-step model covers the whole province:
1. how many trips each zone makes and attracts;
2. where they go;
3. by which mode;
4. which roads they use.

Each LGU then gets its own share, including trips that only pass through it, which enter and leave at gateway
nodes on its boundary.

**Why.** Trips cross municipal borders: Bago, Talisay and Silay commute into Bacolod. A model per city would miss
them, and the national road would look emptier than it is.

### Method ([`scripts/model/run_model.py`](../scripts/model/run_model.py), `npm run model`)

1. **Network** ([`network.py`](../scripts/model/network.py)): every LGU's simulation network stitched together.
   Road nodes are OSM nodes, so neighbouring LGUs share their boundary nodes. The province has 53,338 nodes,
   134,282 edges and 818 zones.
2. **Generation** ([`generation.py`](../scripts/model/generation.py)): productions by age band (chapter 1 rates) and
   purpose. Purposes: home-work, home-school basic and tertiary, home-other, and non-home-based (9.3% of trips). That
   makes 9.4 million person trips a day, or 2.91 per person. Attractions: jobs, enrolment, colleges, commerce,
   regional services and special generators (chapter 2b).
3. **Feedback loop**, until the daily matrix changes by less than 1%:
   - skims on the current travel times;
   - nested-logit logsums;
   - gravity distribution, calibrated to target trip lengths (work 30 min, basic school 18 min, tertiary 45 min);
   - mode constants calibrated to the target shares;
   - an AM-peak assignment (PCU Frank-Wolfe with BPR and Akçelik delays);
   - averaged congested times.

   The run on 2026-12-01 converged in 4 loops.
4. **Time of day:** hourly factors per purpose. The peak hour is 07:00–08:00 with 10% of the day's trips.
5. **Subareas** ([`subarea.py`](../scripts/model/subarea.py)): every trip whose car path touches an LGU goes into that
   LGU's matrix. Ends outside the LGU are replaced by the gateway where the path crosses its boundary. Bacolod has
   15 gateways and Bago 24.

Resulting mode shares for the province: walk 18.7%, motorcycle 26.8%, tricycle 10.5%, car 8.7%, jeepney / bus 35.4%.
Bacolod's matches its targets. Checks are in `_region/travel_model_report.json`:
- model road distances against DPWH distances (Bago 23.1 km against 21.5 km);
- Metro Bacolod vehicle trips against the JICA 2003 study and its 2022 forecast.

### Outputs used by the simulation

- `demand_od.bin` / `demand_od.json`: daily trips by purpose, mode, origin and destination over the LGU's zones
  and gateways, plus hourly factors (DMAT format, appendix).
- `background_flows.bin`: PCU per hour per edge for four periods, from the province assignment.

The browser samples trips from the matrix ([`src/demand/odSampler.ts`](../src/demand/odSampler.ts)); it no longer
generates or distributes demand itself.

---

## 6. The simulation

![Vehicles in lanes at a signalised junction, with the signal panel showing the green approach and seconds left](img/traffic/09-signal-junction.png)
*Lane-level traffic at a signal in Bacolod. Each dot is a vehicle in its lane; the panel shows the light
and the time left.*

**What it does.** Every simulated hour, trips are drawn from the matrix. Each becomes a walker or a vehicle that
leaves its building, follows its route and arrives:
- **Lanes:** vehicles keep to lanes, change lanes to make their turn, and slow behind the vehicle in front.
- **Motorcycles** squeeze between cars, and **jeepneys** stop at the kerb to pick up passengers.
- **Junctions:** vehicles stop at red lights, and at junctions without signals they give way to traffic they
  would cross.
- **Congestion:** when roads fill up, some travellers look for quicker ways.

**Why.** Static models give average delays per road, but planners ask about specific junctions: what happens if
this left turn is banned, or this signal retimed. Those need vehicles that queue and give way.

### Agents and demand

- **How many agents:** with the travel model loaded, the simulation runs about as many agents as there are real
  vehicles on the road (Little's law). That is the trips starting this hour × the mean trip time × a fixed
  delay allowance of 1.2. The count is bounded by 150 and 60,000 agents and moves at most 2% per step
  (`autoTargetAgents` in [`demand.ts`](../src/sim/mobility/demand.ts)).
- **Sample scale:** when the count is capped, each agent stands for k real vehicles. The engine lengthens it and
  its time gap by k, so lanes still store and discharge the real number of vehicles (the sample scale).
- **Walkers** move on footpaths and are not part of the traffic load.

The simulation is split by inheritance into state, network, demand, kinematics and stepping
([`src/sim/mobility/`](../src/sim/mobility/)), with [`MobilitySimulation`](../src/utils/mobilitySim.ts) on top.

### Two movement models

| | Lane engine (normal speeds) | Queue model (fast-forward) |
|---|---|---|
| When | up to 4 simulated seconds per frame (`LANE_MAX_DT_SEC`) | above that |
| Where | [`src/sim/lanes/`](../src/sim/lanes/), in a Web Worker on the live map | [`src/sim/mobility/stepping.ts`](../src/sim/mobility/stepping.ts) |
| Car-following | IDM per vehicle, per lane | single file per edge; queues use the edge's lanes |
| Lane changes | MOBIL; mandatory changes for the next turn; zipper merge at lane drops | none |
| Motorcycles | continuous lateral position (sublane, like SUMO SL2015): filter between cars | a 0.65 share of the congestion delay |
| Jeepneys | kerbside stops every ~500 m (exponential), 5–25 s dwell | moves continuously |
| Congestion | emerges from the vehicles; each edge's speed ratio is smoothed | BPR `1 + 0.15 (V/C)^4`, capped at 1.5 while queues are explicit |

**Lane rules** (`LaneNetwork` in [`network.ts`](../src/sim/lanes/network.ts)):
- Lane 0 is the kerb lane; the Philippines drives on the right.
- Right turns are made from the kerb lane, left and U-turns from the inner lane. Roads with 4 or more lanes allow
  one more lane each.
- A road without an opposing direction is one-way: its lanes are centred on the drawn line.
- A direction closed to all motor traffic does not count as opposing, so a road made one-way loses its centre line
  (chapter 7).

### Junctions

![Bacolod's carriageway split near the Bago boundary: southbound and northbound streams pass each other without waiting](img/traffic/10-carriageway-split.png)
*Where the national road splits into two carriageways, the two directions never cross, so neither gives way.*

- **Signals** ([`junctionSignals.ts`](../src/utils/junctionSignals.ts)):
  - **Where:** junctions mapped in OSM, plus up to 60 inferred ones on busy crossings. An inferred signal needs at
    least 2,600 pcu/h of approach capacity, at least two legs of 800+, and 120 m spacing.
  - **Timing:** approaches are grouped into phases by bearing. Defaults are a 90 s cycle, 3 s amber, 2 s all-red
    and a 10 s minimum green. Timing is fixed or adaptive to the queues.
  - **In the lane engine:** a vehicle stops at red, and at amber when it can stop comfortably.
- **Priority:** at a junction without signals, an approach whose capacity is within 85% of the junction's
  largest is major, and the rest are minor. Where all approaches are equal, nobody has priority: first come,
  first served.
- **Give-way by gap acceptance:**
  - **Who waits:** a minor-road vehicle waits while a major-road vehicle would reach the junction within the
    critical gap. The gap is 4.5 s for cars and 3 s for motorcycles, halved after 10 s of waiting and 2 s after
    20 s.
  - **Only for crossing paths:** it waits only for vehicles whose **movement crosses or joins its own**
    (`LaneNetwork.conflicts`). Each leg's entry and exit points are placed round the junction, with the two lanes
    of a two-way road on their own sides. Two movements conflict if they share an exit or their end points
    interleave round the circle.
  - **Who does not wait:** opposite halves of a road and carriageway splits do not wait for each other.
    Right turns do not wait for oncoming traffic. Left turns and crossing traffic do.
  - **Left and U-turns:** turning left or U on green, or from the main road, gives way to oncoming traffic in the
    same way, with 85% of the critical gap.
  - The give-way capacity of a minor right turn follows the HCM curve (tested).
- **Scenario controls:**
  - **All-way stop:** everyone halts, then goes first come, first served.
  - **Yield:** every approach gives way to the busiest.
  - **Priority / minor per approach**, and **turn bans** (a banned turn is simply not an arc for routing).
- **Deadlock release:** a vehicle stuck for 60 s near the line and not at a red light may squeeze through, so a
  jam that loops back on itself clears.
- **Entering the network:**
  - **When:** a new trip enters its first link only when its lane has room at the start of the link. It enters
    at the speed the gap allows behind moving traffic, or from a standstill behind a stopped queue.
  - **Until then:** it waits off the road, as in SUMO and MATSim.
  - **Why:** a gateway or a busy street that cannot take more traffic builds its queue outside the network,
    instead of stacking vehicles on top of each other. Before this rule, one 299 m gateway link at Bacolod's
    north-east boundary held 1,711 vehicles at the morning peak.

### Congestion and re-routing

- **Speed ratio:** each edge's speed relative to free flow is smoothed over 30 s. It colours the roads and the
  lane tint and multiplies route times.
- **Re-planning:** about 2% of travellers per simulated minute look for a quicker way. They use an edge-state
  Dijkstra over the live times ([`liveReroute.ts`](../src/sim/mobility/liveReroute.ts)), which respects turn
  bans and closures.

### Checks that pin the behaviour

[`laneEngine.test.ts`](../src/__tests__/laneEngine.test.ts):
- signal discharge at a saturation headway of 1.8–2.1 s per lane;
- a two-to-one lane drop passes 70–95% of one lane;
- motorcycles filtering;
- jeepney stops cutting capacity 5–35% (PKJI-like);
- give-way capacity within 15% of HCM;
- a divided-road split not blocking itself;
- left turns waiting for oncoming gaps;
- Bacolod at the morning peak without gridlock.

---

## 7. Road edits and junction controls (the Traffic view)

![The Traffic view with the simulation running: tool bar, lane-level roads with congestion tint, and the Live tab](img/traffic/11-traffic-view-live.png)
*The Traffic view: the tools on the left, the running simulation on the map, the live figures on the right.*

**What it does.** The Traffic view is a sandbox. Click a road to change its lanes, direction, speed limit or
capacity, or close it. Click a junction to change its control (signal, stop, yield, priority, none), ban turns, or
retime the signal. Every change goes straight into the running simulation:
- travellers keep their trips;
- those whose way is now blocked find another;
- the rest gradually discover quicker routes.

Edits can be undone, saved in the browser, exported as a file, and compared with today in a fixed morning-peak
run.

**Why.** A plan is easier to judge when you can watch traffic adjust to it than from a table of numbers.

### Tools and inspector

| Tool (key) | Click on the map |
|---|---|
| Select (V) | Select a road (shift adds more) or junction; its controls open in the inspector's Scenario tab |
| Close (C) | Close or reopen a road |
| Direction (D) | Cycle two-way → one-way along → one-way against |
| Junction (J) | Select a junction; its signs show on the map and can be clicked |
| Lanes (L) | Select roads for lane changes |
| New road (R) | Draw a road, bridge or tunnel snapped to the network |

![Junction inspector at Lacson–Lizares: control, turns per approach, priority and signal timing](img/traffic/12-junction-inspector.png)
*A junction's Scenario tab: control type, the turns each approach may make, priority, and signal timing.*

![Lane reachability: which lanes of each approach reach the chosen exit without a lane change](img/traffic/13-reachability.png)
*Lane reachability for one exit: green lanes reach it directly, red ones need a lane change first.*

The inspector has four tabs:
- **Overview** and **Details:** inventory facts.
- **Live:** vehicles, V/C and speed per direction, or the junction's signal state and queues.
- **Scenario:** the controls.

The map draws lanes as textures, with lane arrows, stop lines, give-way teeth, crossings and signal panels
([`src/layers/roadArt/`](../src/layers/roadArt/)).

### Editing rules

![Lacson Street today: two lanes each way](img/traffic/14-lacson-today.png)
![Lacson Street made one-way: four lanes south-west, no centre line](img/traffic/15-lacson-one-way.png)
![Lacson Street with the north-east lanes taken to zero: two lanes one way, centred](img/traffic/16-lacson-zero-lanes.png)
*One-way rules. Top to bottom: today; one-way, which keeps the whole carriageway; one direction taken to 0
lanes, which keeps that side's two lanes.*

- **One-way:** a two-way road made one-way keeps its whole carriageway. A 2 + 2 road becomes 4 lanes one way, with
  that capacity.
- **Zero lanes:** taking one direction down to 0 lanes (the − button on a two-way road) makes the road one-way the
  other way. It keeps that direction's own lanes.
- **Drawing:** either way, the road is drawn centred with no centre line, and vehicles drive centred.
- **Closures** close the road to all traffic or only to chosen modes.
- **Junction changes:** a junction control other than "signal" removes the signal. One edit per junction replaces
  earlier ones.

### The scenario file

Edits are kept as an ordered list in a JSON scenario (format in [`scenarios/README.md`](../scenarios/README.md),
types in [`src/scenario/types.ts`](../src/scenario/types.ts)):

| Kind | What it does |
|---|---|
| `close` | Closes segments or edges, optionally for some modes only |
| `modify` | Lanes (both ways, or `lanesFwd` / `lanesBwd`, 0 = none), speed limit, capacity factor, one-way |
| `direction` | One-way along (`ab`) or against (`ba`) the OSM way, or two-way (`both`) |
| `addRoad` | A new road, bridge or tunnel between two snapped ends |
| `junction` | Control, per-approach turn bans and priority, signal cycle and green splits |
| `signal` | Add, remove or retime a signal (older form) |

[`applyScenario.ts`](../src/scenario/applyScenario.ts) applies them to a copy of the network. It only appends
nodes and edges and never renumbers, so routes and per-edge data stay valid across edits.
[`run_scenario.py`](../scripts/run_scenario.py) applies the same file to the static Frank-Wolfe model and scores
it with the scenario's utility weights. A worked example is
[`scenarios/bacolod/junction-controls.json`](../scenarios/bacolod/junction-controls.json):
- a banned left turn at Lacson–Lizares;
- an all-way stop;
- a yield junction;
- Gonzaga Street one-way;
- a disabled edit kept for later.

### How a live edit reaches the running simulation

```mermaid
sequenceDiagram
  participant U as You (map / inspector)
  participant S as Scenario store
  participant W as Worker (re-routing)
  participant M as Running simulation
  U->>S: edit (e.g. close a road)
  S->>S: network-only preview (50-250 ms): map redraws
  S-->>M: lane, speed, control, ban, timing edits: at once
  S->>W: full apply with new route trees (after 300 ms quiet)
  W->>S: edited network (~0.6 s for Bacolod)
  S->>M: new simulation adopts the old one's travellers
  M->>M: blocked travellers re-planned, 2%/min look for quicker ways
  M->>U: chart marker: "07:47 Close Lacson Street · 417 re-planned"
```

[`MobilitySimulation.adoptFrom`](../src/utils/mobilitySim.ts) moves the travellers into the new network, along with
their routes, positions, the clock, signal phases and per-edge state:
- **Blocked travellers:** those whose route ahead uses a closed road or a banned turn are re-planned from where
  they are. One with no way through ends its trip and a new trip takes its place.
- **Vehicle positions:** vehicles keep their place along their road but are re-placed in lanes.

![The Live chart after closing a road: a dashed marker at the edit, with the number of travellers re-planned](img/traffic/17-closure-marker.png)
*The Live tab charts trip time, speed and queues for the last 45 simulated minutes, with a marker at each edit.*

![The Compare tab after a run of the Bacolod example scenario: trip time, speed, congested links and signal delay, today against the scenario](img/traffic/18-compare.png)
*Compare runs the 06:15–08:30 morning peak twice with the same seed, today and with the scenario, and reports
the change. Here the Bacolod example scenario: peak V/C −11%, travel time index −1.6%, trip time about the same.
Read the change column, not the levels: see [known limits](#9-known-limits). This run predates the entry rule
above.*

**Saving.**
- **Draft:** the working scenario is kept as a draft in the browser (`twin.scenario.draft.<place>`).
- **Save:** Save and Save as keep named copies in this browser.
- **Share:** Export and Import exchange JSON files; that is the way to share a scenario with someone else.
- **Undo:** Ctrl+Z and Ctrl+Shift+Z undo and redo up to 100 steps.

---

## 8. Rebuilding and testing

In pipeline order, for one place (`--place <slug>`; Bacolod is the default):

| Step | Command | Writes |
|---|---|---|
| OSM extract | `npm run data:osm-extract` | `data/osm/<region>/` |
| Census, barangay demand, area types | `npm run data:demand` | `barangay_demographics.json`, `barangay_demand.json`, `barangay_typology.json` |
| Building population (PSA + WorldPop) | `uv run python scripts/estimate_building_population.py` | `building_population.*` |
| NOSEPT tables | `uv run python -I scripts/extract_nosept.py` | `config/demographics/nosept_2022.json` |
| Households, vehicles; schools, hospitals | `uv run python -I scripts/estimate_building_socio.py`, `uv run python -I scripts/estimate_facility_capacity.py` | `building_socio.*`, `facility_capacity.json` |
| Campuses | `uv run python scripts/build_campuses.py` | `campuses.geojson`, `campus_members.json` |
| Network, zones, campus zones | `npm run data:network` | `build/<place>/trafficsim_state/`, `network_report.json` |
| Road inventory | `npm run data:roads` (all places: `npm run data:roads:all`) | `road_inventory.*`, `road_junctions.geojson`, `mobility_edge_inventory.json` |
| Browser network and buildings | `npm run data:mobility` | `mobility_network.bin`, `mobility_zones.json`, `mobility_buildings.*` |
| Province travel model | `npm run model` | `demand_od.*`, `background_flows.bin`, `_region/travel_model_report.json` |

[`scripts/pipeline.py`](../scripts/pipeline.py) (`npm run pipeline`) runs the stages for every place.

**Tests:**
- `npm test`: the TypeScript suite, including the lane engine, the scenario engine, the lane art and live edits.
- `uv run python -m unittest discover -s scripts -p "test_*.py"`: the pipeline scripts and `run_scenario.py`.

**Screenshots:** the images here are regenerated by
[`scripts/docs/capture_screenshots.mjs`](../scripts/docs/capture_screenshots.mjs) from the dev server
(`npm run dev`), with one step file per image in `scripts/docs/shots/`. Then
[`scripts/docs/finish_screenshots.py`](../scripts/docs/finish_screenshots.py) builds the side-by-side residents
image and reduces every PNG to a 256-colour palette.

**Publishing:** generated data is published with [`publish_data.py`](../scripts/publish_data.py) (object storage
for the large files).

---

## 9. Known limits

- **Model inputs:**
  - Jobs and school seats outside Bacolod use Bacolod's per-resident ratios where the place has no figure of its
    own.
  - Trucks and intercity buses are not modelled.
- **Building figures** (residents, vehicles, poverty) are modelled estimates. Only barangay and LGU totals are
  official.
- **The lane engine:**
  - After a live edit, vehicles keep their place but are re-placed in lanes, so queues re-form over a few seconds.
  - Signal heads' "change mode" in the inspector is display only.
- **The fast-forward queue model** has no hard storage limit: in a severe jam an edge can hold more vehicles than
  fit on it. Its junction and signal rules match the lane engine's crossing test.
- **Network data sets real bottlenecks.** Example: in Bago's town centre a two-lane road (edge 8739) feeds a
  one-lane road (edge 8751, about 1,400 vehicles an hour), and the queue backs up through the centre at the
  morning peak.
- **The morning peak congests too much over a full run.** Measured on Bacolod, 06:15–07:45 (the last 30 minutes
  averaged):

  | Run | Travel time index | Average trip |
  |---|---|---|
  | Live setup (about 39,000 agents) | 4.2 | 64 min |
  | Compare setup (9,000 agents) | 2.5 | 44 min |

  These are after the entry rule; before it, they were 4.7 and 5.7. The live view looks calm only in its first
  simulated minutes. The causes:
  - **Real bottlenecks:** about a quarter of the most jammed links are at or over capacity in the province model's
    own equilibrium (V/C 0.9–1.15).
  - **Spillback:** queues back up into blocks of short residential streets, where junctions have no priority and a
    queue can fill a whole block.
  - **Fixed routes:** routes are free-flow paths fixed at departure. The live view re-plans 2% of travellers a
    minute; the Compare run does not re-plan at all.
- **The Compare run's sampling:** 9,000 fixed agents in 4-second steps (`AM_PEAK` in
  [`compare.ts`](../src/scenario/compare.ts)). Each agent ends up standing for up to 25 vehicles, a platoon up to
  160 m long, and many wait to enter. Its changes between today and a scenario can be compared; its levels cannot.
- **Closures and new roads:** edits that change routes reach the simulation after the background rebuild (under a
  second).
- **Saved scenarios** stay in one browser; export a file to move or share one.
- **`HANDOFF_CLAUDE_OPUS.md`** describes an earlier stage (binary v2, no lanes or travel model). This document
  supersedes it for the traffic simulation.

---

## Appendix: file formats and constants

### `mobility_network.bin` (BMOB v3, little-endian, 4-byte aligned)

| Block | Type | Length |
|---|---|---|
| Header `[0x424D4F42, version 3, nNodes, nEdges, nPts, nZones, nProfiles 3, 0]` | u32 | 8 |
| `nodeLon`, `nodeLat`, `nodeElev` | f32 | nNodes each |
| `edgeSrc`, `edgeDst` | u16 (+pad) | nEdges each |
| `edgeLenKm`, `edgeCapacity` | f32 | nEdges each |
| `edgeT0Sec` (walk, motorcycle, tricycle, car, jeepney; ≥ 1e6 = closed to that mode) | f32 | 5 × nEdges |
| `geomOffs`, `geomCoords` (lon, lat) | u32, f32 | nEdges + 1, 2 × nPts |
| `fromHubPrevEdge` (index `(profile × nZones + zone) × nNodes + node`, 0xFFFF none) | u16 | 3 × nZones × nNodes |
| Lane block (v3): `edgeLanes` u8, `edgeLaneWidthDm` u8, `edgeFriction` u8, `edgeSatFlow` u16 | | nEdges each |

### `demand_od.bin` (DMAT v1)

Header `u32[8] = ['DMAT', 1, nPurposes, nModes, nZones, nGateways, 0, 0]`, then float32 daily trips
`[purpose][mode][from][to]` over the LGU's zones (in `mobility_zones.json` order), then its gateways. Home-based
cells are production → attraction pairs: one outbound trip and one return, timed by the purpose's `out` and `back`
hourly shares in `demand_od.json`. Non-home-based cells are one-way trips.

### Constants worth knowing

| Constant | Value | Where |
|---|---|---|
| Lane-engine limit | 4 simulated s per frame | `LANE_MAX_DT_SEC`, `src/sim/mobility/settings.ts` |
| Agents | 150 – 60,000; delay allowance 1.2 | `src/sim/mobility/constants.ts` |
| Critical gap (car / motorcycle / tricycle / jeepney) | 4.5 / 3.0 / 4.0 / 5.0 s; left and U-turns × 0.85 | `LANE_MODE_PARAMS`, `src/sim/lanes/engine.ts` |
| Give-way patience | gap halved after 10 s, 2 s after 20 s; deadlock release after 60 s | `src/sim/lanes/engine.ts` |
| Major approach | capacity ≥ 85% of the junction's largest | `src/sim/lanes/network.ts` |
| Signal defaults | 90 s cycle, 3 s amber, 2 s all-red, 10 s minimum green | `src/utils/junctionSignals.ts` |
| Queue-model slow-down cap | 1.5 while car-following is on | `src/sim/mobility/stepping.ts` |
| WorldPop blend, clip | 1, 0.05 – 20 | `scripts/export_trafficsim_network.py` |
| Access nodes per zone and role | 32 | `scripts/export_trafficsim_network.py` |
| Campus thresholds | higher ed, malls, mills, hospitals always; schools 2,000+ students or 30+ buildings; ≤ 2 km²; ≤ 90% of parent | `scripts/campus_zones.py` |
| Re-planning | 2% of travellers per simulated minute | `src/utils/mobilitySim.ts` |
