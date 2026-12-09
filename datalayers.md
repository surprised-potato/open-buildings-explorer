# Data layers

What data the Bacolod City 3D Digital Twin uses today, where it comes from, how to rebuild it, and which free datasets we could add next.

How to read the status marks in section 4:
- **Checked**: licence or availability confirmed from a page or search result during this review (linked).
- **From notes**: taken from our own research notes (`trafficsim_map/research_notes/Bacolod barangay demand data/`), which flag some items as unverified.
- **From memory**: my general knowledge, not checked here. Confirm the licence before using.

Everything here is free to use. "Free" does not always mean "free to redistribute": ODbL data needs attribution and share-alike if we publish a derived database.

---

## 1. Current layers

All files live in `public/data/bacolod/` unless noted. Sizes as of 2026-11-27.

### 1.1 Base geography and buildings

| Layer | File | Source | Licence | Rebuild |
|---|---|---|---|---|
| Buildings (203,517 footprints) | `bacolod_buildings.pmtiles` (41 MB) | Overture Maps buildings, release 2026-11-18.0 (merges OSM, Esri, Google, Microsoft footprints) | ODbL | `npm run data:fetch` |
| Roads (28,304) | `bacolod_roads.pmtiles` (8.9 MB) | Overture transportation | ODbL | `npm run data:fetch` |
| Base features (water, land use, parks) | `bacolod_base.pmtiles` | Overture | ODbL | `npm run data:fetch` |
| Barangay boundaries (61) | `boundaries.geojson` | Overture divisions, OSM snapshot as fallback (Bacolod's current file was built with Overpass) | ODbL | `npm run data:fetch` |
| Barangay boundaries, 31 other LGUs (617) | `boundaries.geojson` per LGU (`boundary_source`, `psgc_code`) | NAMRIA/PSA survey polygon (version 2023-11-06) first, full resolution, from github.com/faeldon/philippines-psgc-shapefiles release v1.0.1 (`PH_Adm4_BgySubMuns`), assigned to the LGU by location (the file uses current NIR PSGC codes); Overture or OSM polygon only for names NAMRIA lacks; Voronoi cells as a last fallback. Input `data/namria/negros_occidental_full.geojson` (gitignored) | Credit NAMRIA and PSA (data CC BY-IGO); repo code MIT | `uv run python scripts/fetch_namria_fullres.py` once, then `uv run python scripts/fetch_bacolod.py --place <slug> --boundaries-only` and `uv run scripts/pipeline.py --place <slug> --offline`; compare with `scripts/check_namria_boundaries.py` |
| Building classes | inside buildings tiles | Computed in three passes: (1) evidence: Overture classes, OSM and Overture POIs, campus polygons, names, land use; (2) morphology rules, including rural homes (`morph_rural`) and sheds and huts under 20 m² (class `ancillary`); (3) a random forest (`overrides/building_class_model.json`, `scripts/building_class_model.py`) that only replaces unknown or inferred classes at 95% confidence. Province-wide: 0.9% unknown (was 22.8%), but only about 3.5% of buildings have real evidence; the rest is inferred and labelled so (`class_source`, `class_confidence`) | derived | `npm run data:osm`, retrain with `npm run data:class-model` |
| Building heights | inside buildings tiles | Overture heights where present, Google Open Buildings 2.5D where it matches, otherwise estimated. Only 27 measured and 680 from floors; **202,810 (99.7%) are estimates** | derived | `npm run data:fetch`, `scripts/enrich_heights_25d.py` |
| Landmarks, labels | `building_labels.geojson`, `src/layers/builtins/landmarksLayer.ts` | Hand-curated list + building names | n/a | edited by hand |

### 1.2 Places of interest

| Layer | File | Source | Licence | Rebuild |
|---|---|---|---|---|
| POIs (6,883: OSM 2,252, Overture 4,126, Foursquare 55 matched) | `building_pois.json` (4 MB) | OSM snapshot (Bacolod's current file was built with Overpass); Overture Places (Meta, Microsoft, AllThePlaces, Uberall); Foursquare Open Source Places via Overture | ODbL (OSM); Overture Places and Foursquare are permissive, check the current release | `npm run data:osm` |
| POI trust votes (verified / unverified / unrated) | same file, fields `vote_score`, `trust`, `votes` | Computed from street match, source type and phone conflicts | derived | `uv run python -I scripts/score_poi_votes.py` (rerun after every `data:osm`) |
| POI heatmap | `poiHeatmapLayer.ts` | from `building_pois.json` | derived | n/a |
| Campuses | `campuses.geojson`, `campus_labels.geojson`, `campus_members.json` | OSM campus, mall and mill outlines with the buildings inside each (auto-detected candidates are off by default: `--candidates`) | ODbL, derived | `uv run scripts/build_campuses.py --place <lgu>`, review in `overrides/<lgu>/campuses.json`; `--eval` for the holdout check |
| Power plants: installed and dependable MW, fuel, owner, sources that disagree | `_region/power_grid.geojson` (kind `plant`), report `data/power/plants_report.json` | DOE "List of Existing Power Plants (grid-connected)", Visayas grid, 31 May 2024 (hand-transcribed to `overrides/_region/power_plants/doe_negros.csv`) joined to the OSM plants; WRI Global Power Plant Database v1.3 for a second figure and coordinates where they agree with DOE's municipality | DOE public; WRI CC BY 4.0; OSM ODbL | `npm run data:power` (runs `build_power_plants.py`, then `build_power_grid.py`); DOE plants with no OSM or WRI match are listed in the report and placed by hand in `overrides/_region/power_plants/placements.csv` (id,lon,lat) |
| Power projects (planned, under construction) | `_region/power_projects.geojson` | DOE "Committed power projects", Visayas, 30 Aug 2024 (`overrides/_region/power_plants/doe_projects.csv`); a site comes from a hand placement or the unfinished plant already mapped in OSM | DOE public | `npm run data:power-plants` |
| Sugar mills confirmed by bagasse power plants | `campuses.geojson` (`source: plant`) | A bagasse cogeneration plant inside or within 300 m of an industrial outline, or of a cluster of industrial buildings; plants without coordinates match an outline by name or `short_name` | derived | `build_campuses.py` |

### 1.3 Terrain

| Layer | File | Source | Licence | Rebuild |
|---|---|---|---|---|
| Elevation grid, relief, slope, contours, Terrarium tiles | `dem/*` | Copernicus GLO-30 DEM (30 m DSM) | Copernicus, free and open | `npm run data:dem` |
| Bare-earth DEMs (FABDEM v1-2, GEDTM-30): Terrarium z10–z12, relief, slope, sampling grid | `_region/dem/fabdem/*`, `_region/dem/gedtm30/*`, `_region/terrain.json` (`variants`) | FABDEM v1-2 (Univ. of Bristol via Fondazione LINKS COGs); GEDTM-30 (OpenGeoHub / OpenLandMap COG) | FABDEM CC BY-NC-SA 4.0; GEDTM-30 CC BY 4.0 | `npm run data:alt-dems` |
| Watershed network, rainfall climatology, project screener & 90 m Dam Designer grids | `_region/watershed/streams.pmtiles`, `subcatchments.pmtiles`, `reach_graph.json`, `candidates.json`, `fabdem_90m.bin`, `gedtm30_90m.bin` | FABDEM v1-2 (primary) + GEDTM-30 (cross-check), Copernicus ERA5-Land daily precipitation (2005–2024 via Open-Meteo), ESA WorldCover 10 m, OSM waterways | FABDEM CC BY-NC-SA 4.0; ERA5-Land / GEDTM-30 / WorldCover CC BY 4.0; OSM ODbL | `npm run data:watershed` |

### 1.3b Hazards and land cover (added 2026-11-27)

| Layer | File | Source | Licence | Rebuild |
|---|---|---|---|---|
| Storm surge advisories 1-4 (reached by 2-3 m, 3-4 m, 4-5 m, over 5 m) | `hazards.geojson` (0.3 MB) | Project NOAH, UP Resilience Institute, province shapefiles (input in `data/noah/`, not served) | ODbL, credit Project NOAH, derived data stays ODbL | `npm run data:hazards` |
| Per-building hazard flags (surge advisory reaching it, elevation below 3 m) | `building_hazard.bin/json` (2.6 MB) | Same + Copernicus DEM | derived (ODbL) | `scripts/estimate_building_zonal_values.py` |
| Storm surge exposure by barangay (buildings and value) | inside `barangay_property.json` (`surge`, `surgeValue`) | same script | derived | same |
| Land-cover shares per barangay (tree, crop, built-up, grass, water...) | `barangay_landcover.json`; `tree_cover_pct`, `built_up_pct`, `cropland_pct` merged into `barangay_analytics.json` and `boundaries.geojson` | ESA WorldCover 10 m 2021 v200, clipped to Bacolod (input in `data/landcover/`) | CC BY 4.0 | `npm run data:landcover` (rerun after every `data:analytics`) |
| Population grid used for home weights | `data/popgrid/phl_pop_2020_CN_100m_R2025A_v1.tif` (63 MB, not served); stats in `mobility_zones.json` under `population_grid` | WorldPop Global2 R2025A, Philippines 2020, 100 m constrained | CC BY 4.0 | read by `npm run data:mobility` |
| Signals, crossings, stops, bus routes, tag-coverage audit | `transport_osm.json`, `transit_routes.geojson` | OSM snapshot (Geofabrik extract) | ODbL | `npm run data:transport` |

What each one actually changed (and where the data fell short):
- **NOAH flood maps (5, 25, 100-year) do not cover Bacolod City.** The shapefiles clip to under 5 km2 inside our bounding box and none of it lies inside the city, so `build_hazard_layers.py` drops them (recorded in `hazards.geojson` `meta.dropped`). Storm surge does cover the coast: 19.3% of buildings (about 29,600, estimated value near 29% of the city total) are reached by the largest modelled surge, 11,402 of them already at 2-3 m. River and rain flooding is still unmapped.
- **WorldCover cannot classify the 32,506 unknown buildings.** Cross-tabulating class against land cover: unknown buildings sit under tree cover 52% of the time (houses 37%, commercial 14%), which says they are not commercial but not what they are. Its real value is land cover itself: the city is about 42% tree canopy, 20% cropland, 20% built-up, against 0.5% mapped parks in OSM.
- **Population grid**: WorldPop sums to 571,215 inside the city versus 600,783 from PSA (95%). After rescaling to PSA per barangay, 5.9% of people land in cells with no residential buildings. Home weights follow the grid fully since 2026-12-04: each barangay's census total is split over its cells in WorldPop's proportions, then by floor area within a cell (factor clipped to 0.05 to 20; it was a 50/50 blend clipped to 0.2 to 5).
- **OSM road attributes**: signals, lanes and maxspeed were checked. `trafficsim_map/osm_import.py` already reads `maxspeed`, `lanes` and `oneway`, and lane tags are common on trunk (98%) and primary (98%) roads but rare on tertiary (19%) and residential (2%) ones, so missing lanes matter little for the main corridors. Only 27 OSM traffic signals exist in Bacolod; 20 snapped to graph nodes and now add a 20 s expected delay for motorised modes (assumption: about half a typical cycle). OSM also holds 23 bus/jeepney route relations (19 city routes after dropping intercity coaches), now a map layer.

### 1.4 Economics and demographics

| Layer | File | Source | Licence | Rebuild |
|---|---|---|---|---|
| BIR zonal values (1,629 street entries in Bacolod; all 32 LGUs) | `bir_zonal_values.json`, fields merged into `barangay_analytics.json` and `boundaries.geojson` | BIR Revenue Region 12: RDO 77 Bacolod DO 058-2023 (eff. 2023-11-01: Bacolod, Silay, Talisay, Murcia, Salvador Benedicto), RDO 76 Victorias DO 075-2023 (eff. 2023-12-15: 9 northern LGUs), RDO 78 Binalbagan DO 077-2023 (eff. 2023-12-19: 18 southern LGUs). Inputs in `data/bir_zonal/` | public government document | `npm run bir -- --all` (separate pipeline, see `scripts/bir_pipeline.py`) |
| Bacolod City proposed 2028 Schedule of Market Values (310 street rows, 304 residential subdivisions, agricultural, buildings, accessories, condominiums, cemeteries) | `smv_2028.json` (all schedules), `barangay_smv.json` (per-barangay medians for the lens), `building_smv.bin/json` (per-building SMV: shops take their street's row, houses their barangay's subdivision median; written by the `building-values` stage) | Bacolod City government, General Revision 2028 proposal (9 PDFs, saved in `data/sources/bacolod-smv-2028/`, downloaded 2026-12-09). **Proposed, not adopted.** Hand corrections for unreadable rows are in `config/bacolod_smv_overrides.json` | public government document | `npm run data:smv` (pipeline stage `smv`) |
| Year each building first appears; new building sites with no footprint | `building_first_seen.bin/json`, `new_building_sites.geojson` | Google Open Buildings 2.5D Temporal v1 (Sentinel-2, one image per year 2016-2023; Sirko et al. 2023, arXiv:2310.11622). Presence confidence for every year and 2023 height, read at the model's 4 m resolution from the public bucket into `data/obt/` (about 1.35 GB downloaded once) | CC BY 4.0 or ODbL | `uv run python -I scripts/fetch_open_buildings_temporal.py`, then pipeline stage `first-seen` |
| Residents per building, census-matched | `building_population.bin/json` | PSA 2020 barangay totals spread over each barangay's homes by residential floor area, nudged by the WorldPop 100 m grid. Barangay sums equal the census | CC BY / derived | pipeline stage `population` |
| Residents per building, WorldPop-only (second estimate, user picks in the app) | `building_population_worldpop.bin` (same layout), totals in `building_population.json` under `worldpop` | WorldPop Global2 R2025A 2020 100 m constrained (already in `data/popgrid/`): each cell's people split among the buildings in it by home weight, not rescaled. Province: 2.70 M placed in buildings vs PSA 3.22 M; per LGU the WorldPop total is -13% to +5% of PSA | CC BY 4.0 | pipeline stage `population` |
| Night-lights basemap ("Night lights" in the top bar) | `_region/night_lights_2020_<r>_<c>.png` (4 parts, 2.3 MB) and `night_lights_2020.json`; Black Marble tiles are fetched live from NASA GIBS | HREA 2020 light score (see next row) warped to Web Mercator at 30 m, over NASA Black Marble 2016 (VIIRS, about 500 m, GIBS `VIIRS_Black_Marble`, no key) | CC BY 4.0 / NASA (public domain) | `uv run python -I scripts/build_night_lights_overlay.py` after `npm run data:hrea` |
| Likely electricity access per building; dark clusters | `building_electrification.bin/json`, `unelectrified_clusters.geojson`; province-wide `_region/unelectrified_clusters.geojson` (9 MB, 25,456 cells of 250 m) and `_region/unelectrified_meta.json` | HREA v1.1 (University of Michigan / World Bank Light Every Night, from NASA/NOAA VIIRS-DNB): settlement light score 2013-2020 and share of nights lit 2020, 1 arc-second on HRSL settlements. Region window read from `s3://globalnightlight/HREAv1.1_COGs/PHL/` into `data/hrea/` (39 MB, Float32 kept so "no settlement" never reads as dark). Thresholds (lit >= 0.5, unlit < 0.2, remote >= 1 km from a lit pixel) are assumptions; buildings first seen 2021+ are not scored | CC BY 4.0 | `npm run data:hrea` once, pipeline stage `electrification`, then `npm run data:unelectrified` |
| Estimated electricity use per building (kWh per year, 2021 basis) | `building_power.bin/json` per LGU (relative weights); `_region/power_use.json` (utility factors, MWh by LGU, class and barangay, checks); source tables in `overrides/_region/power_use/` | Utility sales by class: NOSEPT 2022 Table 13.2 (CENECO/NEPC and NOCECO 2021 actuals), NONECO 2025-2034 PSPP (2021 total with its 2024 class shares, assumed); customers NOSEPT Table 13.3; LGU to utility from Table 13.1A. Spread over buildings by residents (homes) or floor area x intensity ratio by building class (ratios are assumptions in `intensity.csv`), switched off where HREA says probably unelectrified. Street lights, water systems and other non-building lines are not allocated; sugar mills are flagged (partly self-supplied). Modelled, not metered | Public reports (provincial planning office, NEA/DOE filings) | `npm run data:power-use` (pipeline stage `power-use`, then `scripts/calibrate_power_use.py`) |
| Per-building zonal value and structure estimate | `building_zonal.bin/json` (3.2 MB) | Computed: nearest named road to a BIR street, with fallbacks. Land = zonal x lot area; structure = footprint x floors x assumed cost. Assumptions are in the JSON | derived | `uv run python -I scripts/estimate_building_zonal_values.py` |
| Property value by barangay, low-lying exposure | `barangay_property.json` | Same script | derived | same |
| Listing asking prices (raw input only, not published yet) | `data/market/dotproperty/listings_<date>.csv` and `summary_<date>.csv` (medians by LGU, sale/rent, type) | Dot Property search pages for Negros Occidental (about 670 for sale, 32 for rent on 2026-12-02); `--details` adds lat/lon and land/usable area from each ad. These are asking prices, not sales. Lamudi and MyProperty block scripted requests (HTTP 401) and OnePropertee's robots.txt disallows AI crawlers, so they are not used | listing site; robots.txt allows the pages used; raw HTML cached, not redistributed | `uv run python -I scripts/scrape_market_prices.py [--details]` (3 s between requests; `--offline` re-parses the cache) |
| Election results 2010–2025 (votes per candidate per city or municipality, every race from president to councilor) | `_region/elections.json` (0.9 MB) | OpenHalalan "Philippine Election Project" (github.com/RobertRLeung/OpenHalalan, release data-latest, `NLE_Vote_Counts_2007-2025.csv.gz`, compiled from COMELEC results; input in `data/sources/openhalalan/`). Ranks recomputed from votes; party codes made canonical; 2010 lacks 5 LGUs, 2013 is local races only | COMELEC public results; the repository states no licence (NOASSERTION), so credit the source and check before redistributing the raw file | `npm run data:elections` |
| Election results 2025 per barangay and precinct (every race; registered voters, voters, turnout) | `_region/elections_2025_barangays.json` (0.5 MB), `{lgu}/election_2025.json` (2 MB in all) | COMELEC 2025 election returns: precinct CSVs from github.com/klescosia/ph-elections2025 (`data/NIR.tar.gz`, input in `data/sources/comelec-2025-er/`); each return's header (registered voters, voters, turnout) fetched from 2025electionresults.comelec.gov.ph by `scripts/fetch_comelec_2025_er.py` (URL pattern from github.com/ianalis/scraper2025, MIT). Barangay = sum of its clustered precincts; LGU sums checked against the canvass. Love Negros affiliations: `scripts/curated/alliances_2025.json`, each with its news source | COMELEC public results; klescosia/ph-elections2025 states no licence, so credit the source | `npm run data:elections-2025` |
| Barangay analytics (61) | `barangay_analytics.json` | Computed from buildings, POIs, DEM | derived | `npm run data:analytics` |
| Age structure by barangay | `barangay_demographics.json` | PSA 2020 Census of Population and Housing, single-year age by barangay, via HDX (input in `data/psa/`) | CC BY | `uv run python -I scripts/parse_psa_age_sex.py` |
| Cropland cells and fishing anchors | `cropland_cells.json` (250 m cells: hectares, barangay; water-edge anchors) | ESA WorldCover 10 m 2021 v200 class 40 (cropland), 80 and 95 (water, mangrove) | CC BY 4.0 | pipeline stage `cropland` (`scripts/build_cropland.py`) |
| Jobs by sector per LGU, per cell and per barangay (modelled) | `employment.json` per place; `_region/employment.json` | PSA LFS 2024P employed (NIR Quickstat Oct 2026), LFS Table 1 (labor force, CV), LFS Jan 2026 Table 8 (industry, regional) and Table 7 (occupation floor), NOSEPT 2022 Tables 5.3a/b (registered jobs), PSA 2020 age bands; register with hashes in `config/employment_sources.json`; method in `docs/employment-methodology.md` | PSA / PPDO public tables | pipeline stage `employment`; audit `uv run python -I scripts/verify_employment_sources.py` |
| Jobs by sector and cropland per barangay (modelled) | `barangay_employment.json` | `employment.json`, `cropland_cells.json`, zone jobs from the network state; shown in the barangay and LGU inspectors and the "Jobs & cropland" report | derived | pipeline stage `barangay-employment` (`scripts/build_barangay_employment.py`) |
| Trip purpose production per barangay | `barangay_demand.json` | Age bands x JICA Metro Cebu 2014 trip rates x an **assumed** age-to-purpose table; calibrated to the model's 48/35/17 | derived | `scripts/build_barangay_demand.py` |
| Barangay area types | `barangay_typology.json` | k-means (k = 4) on urban form, POIs, jobs, age structure | derived | `scripts/classify_barangays.py` |
| Site-selection catchment grid | `catchment_grid.json` | Computed from buildings and POIs | derived | with `data:analytics` |

Run the three demand scripts together with `npm run data:demand`, then `npm run data:mobility`.

### 1.5 Mobility

| Layer | File | Source | Licence | Rebuild |
|---|---|---|---|---|
| Road graph (13,429 nodes, 35,162 edges) | `mobility_network.bin` (7.4 MB) | Companion project `trafficsim_map` (OSM extracted via Overpass, 2026-11-15; other LGUs use the snapshot), exported by `scripts/export_trafficsim_network.py` | ODbL | `npm run data:mobility` |
| OSM province extract (roads, POIs, compounds, transit, activity buildings, admin boundaries); replaces all Overpass queries | `data/osm/negros-occidental/*.json` (not served) | Geofabrik Philippines extract (615 MB, `data/osm/geofabrik/`), cut by `scripts/extract_osm_region.py` in about 7 min | ODbL | `npm run data:osm-extract` (the pipeline runs it once per new download) |
| Road graph, zones and demand for LGUs other than Bacolod | `build/<place>/trafficsim_state/` | Province extract + the author's trafficsim_map code (`vendor/trafficsim/`), zones from our boundaries, population from PSA. Validated on Bacolod: 13,433 vs 13,429 nodes, zone jobs and students correlation 1.000 | ODbL / derived | `npm run data:network -- --place <slug>` (pipeline stage `network`) |
| Zones, skims, demand | `mobility_zones.json` | Same export + `barangay_demand.json` + `barangay_typology.json` | derived | `npm run data:mobility` |
| Building origin/destination table (153k) | `mobility_buildings.bin/json` | Same export | derived | `npm run data:mobility` |
| Street name per network edge | `mobility_edge_streets.json` | Nearest named OSM road within 25 m, from `scripts/export_edge_streets.py` | ODbL | runs after the export |
| Demand parameters | inside `mobility_zones.json` | JICA Metro Cebu 2014 household survey (2.97 trips/person/day, purpose shares, age rates). Bacolod has no survey of its own in our data | published report | n/a |

### 1.6 What the app builds from these (not stored as data)

Reports (`src/reports/`), the live and background simulation, corridor and trip-generation roll-ups, and the building inspector all read the files above. Nothing is fetched from a server at run time except these static files.

### 1.7 Pipeline order

The order is now encoded in `scripts/pipeline.py` (see `pipeline-plan.md`). Run it instead of the
individual `data:*` scripts:

```
npm run pipeline -- --place bacolod --offline   # rerun only what is out of date, no network
npm run pipeline -- --place bacolod --refresh   # re-fetch Overture / DEM, then everything downstream
npm run pipeline -- --list                      # stages and places
```

Stages, in order: place-meta, fetch, dem, osm, overrides, analytics, zonal, poi-votes, hazards,
building-values, transport, demographics, demand, typology, mobility, edge-streets, landcover, population,
first-seen, electrification, then
QA checks (barangay count, unassigned land, census match, size). Each place's settings live in
`regions/negros-occidental.json`; hand corrections (such as the Bata boundary) live in
`overrides/<place>/`. The old rules ("rerun zonal after analytics", "landcover after mobility") are
handled by stage fingerprints, so a change reruns exactly the stages downstream of it.
After `electrification` has run for every LGU, `npm run data:unelectrified` merges the province-wide cluster file.
Then `npm run data:region-tiles` builds the province-wide map tiles the app draws from (see 1.8).

### 1.8 Province-wide tiles (`_region/`, added 2026-11-29)

The app shows every LGU on one map and loads only the tiles in view. `scripts/build_region_tiles.py` writes:

| File | What | Size |
|---|---|---|
| `buildings_0.pmtiles`, `buildings_1.pmtiles` | Every building once (861,702; each LGU's own tiles overlap its neighbours by about 300 m), owned by the LGU whose per-building tables list it, split at latitude 10.549 into two halves of equal count (GitHub Pages refuses files over 100 MB; `--shards` raises the count for bigger regions). Each building carries its data as attributes: `lgu`, `brgy`, `res` / `res_wp` (residents, census-matched / WorldPop), `fy` (year first seen), `el` (electricity class), `zv` / `zt` (zonal value and match tier), `hz` (surge). Layer `buildings` z14-15; the map stretches z15 tiles closer in | 52 + 50 MB |
| `mass.pmtiles` | `mass` (100 m cells: count, cover, mean height, people, lit share, main class) z11-13, `mass_lo` (400 m) z8-10, and building `labels` z15 | 10 MB |
| `roads.pmtiles` | All roads z12-16, `roads_major` (trunk to tertiary) z8-11 | 33 MB |
| `base.pmtiles` | Water and land use z10-15 | 5 MB |
| `overlays.pmtiles` | `new_sites`, `hazards`, `transit` z10-16 | 10 MB |
| `boundaries.geojson` | Every LGU outline and barangay with the analytics fields, tagged `lgu` | 1.3 MB |
| `tiles.json` | Files, layer zooms, places, attribute codes, build stats | small |

Colour modes read the baked attributes, so nothing loops over buildings in the browser. The inspector loads the
clicked building's own LGU tables on demand. The active LGU (simulation, reports, analytics, search) follows the
LGU at the centre of the view, or stays pinned. With these files present, `publish_data.py` leaves out each LGU's
own buildings, roads and base tiles and labels.


The single-step `npm run data:*` scripts still work and default to Bacolod; pass `-- --place <slug>`
to point one at another place.

---

## 2. Known weak spots in the current data

These are what the proposals below try to fix.

1. **Heights**: 99.7% of buildings have estimated heights, so 3D volume, floor area and structure value rest on a heuristic.
2. **Building class**: 16% unknown and 52% only inferred; residential is mostly inferred from shape.
3. **Population inside a barangay**: all buildings in a barangay are weighted by footprint, not by who lives there.
4. **Flooding**: storm surge is now mapped (Project NOAH), but river and rain flooding is not: NOAH's flood maps do not cover Bacolod. "Low-lying" is still elevation below 3 m on a 30 m DEM.
5. **POIs**: Overture and Foursquare pins are often wrong (see the Sugaree example); trust votes only flag them.
6. **Road attributes**: lanes, speed and one-way are used where OSM has them (well mapped on trunk and primary roads, thin on tertiary and residential); signals are sparse (27 in OSM) so most junction delay is still missing.
7. **Demand calibration**: there are no Bacolod traffic counts, so mode split (the background run gives about 70% walking) and trip lengths are unvalidated.
8. **Jobs and school seats**: attractions are modelled, not counted.
9. **Public transport**: OSM has 19 city route relations and 329 stops (a community map, not the official LPTRP); the simulation does not use them yet.

---

## 3. Proposals, grouped by value

Effort: S = a day or less, M = a few days, L = a week or more. Impact is what changes in the app.

### A. Do first: high impact, free, low risk

| # | Dataset | What it adds | Where it plugs in | Licence | Size / effort | Status |
|---|---|---|---|---|---|---|
| A1 | **DONE (surge only)** **Project NOAH hazard maps** (flood by return period, landslide, storm surge; shapefiles per province) | Real flood exposure instead of the 3 m elevation proxy. Buildings and estimated value at risk by hazard level | New layer + rewrite the "Low-lying exposure" report; per-building flood class in the inspector (point-in-polygon in `estimate_building_zonal_values.py`) | Open Data Commons ODbL (confirmed in NOAH's own `NOAH_License.pdf` and `metadata_flood.txt`, shipped with the mirror) | tens of MB, M | Checked: [Space Climate Observatory](https://www.spaceclimateobservatory.org/noah), mirror on [Hugging Face](https://huggingface.co/datasets/Siesta-22/project-noah-hazard-maps) (unofficial). NOAH says it is still in beta, so keep the source version in the file |
| A2 | **DONE (audited)** **More OSM road attributes**: `lanes`, `maxspeed`, `oneway`, `highway=traffic_signals`, crossings, `public_transport` stops, bus routes | Better capacity and free-flow speed on the graph, signal delay, stops for a transit layer | Extend the `trafficsim_map` Overpass pull and `export_trafficsim_network.py`; check first what the exporter already uses | ODbL | small, M | From notes: pipeline already uses Overpass |
| A3 | **DONE** **WorldPop 100 m constrained population** (R2025A), or Meta HRSL 30 m, or GHS-POP 100 m | Population inside each barangay at 100 m. Distribute each barangay's PSA total to buildings so home weights follow where people live | `mobility_buildings` home weights; barangay profile dot map; replaces footprint-only residential weighting. Rescale to PSA 2020 totals | WorldPop CC BY 4.0; HRSL CC BY; GHS-POP CC BY 4.0 | about 1-10 MB for Bacolod, M | From notes: [WorldPop hub](https://hub.worldpop.org/geodata/summary?id=78816) (1 km file confirmed; exact 100 m URL unverified). No study validating any of these against PSA barangay counts in the Philippines |
| A4 | **DONE (context, not classification)** **ESA WorldCover 10 m** (2020 and 2021) | Tree, crop, built-up, water, bare land at 10 m | Better green-space share; land-cover prior for the 32,506 unknown buildings and for "Parks & vegetation"; mask for the DEM | CC BY 4.0 | few MB, S | Checked: [AWS registry](https://registry.opendata.aws/esa-worldcover-vito/index.html), [ESA download page](https://worldcover2021.esa.int/download) |
| A5 | **PSA 2020 urban/rural flag and household counts** (HDX total population file) | Official urban/rural label per barangay; household size | Validate the classifier (PSA label versus our four types); household-based trip generation | CC BY | tiny, S | From notes: file listed, household counts per barangay not retrieved |

### B. Worth doing: medium impact

| # | Dataset | What it adds | Where it plugs in | Licence | Size / effort | Status |
|---|---|---|---|---|---|---|
| B1 | **GlobalBuildingAtlas** (TUM, 2025): footprints, 3 m height raster, LoD1 models for 2.75 billion buildings | A global height estimate from satellite imagery to replace the heuristic for 99.7% of buildings | Height prior or cross-check in `enrich_heights_25d.py`; compare against our estimates before replacing | Polygons appear to be ODbL; **height licence not confirmed** | tile download, M | Checked that it is open: [ESSD paper](https://essd.copernicus.org/articles/17/6647/2025/), [mediaTUM](https://mediatum.ub.tum.de/1782307). Licence for heights unverified |
| B2 | **Mapillary street-level detections** (signs, signals, lane markings, crosswalks) | Signals and speed limits where OSM is empty; photo links in the inspector | Network attributes; optional photo panel | CC BY-SA for images and map data (from memory); free API token | M | From memory |
| B3 | **DOH health facility list (NHFR)** | Official hospitals and clinics with type and bed class | Match to OSM/Overture pins to fix class and trust; weights for health-trip attraction | not verified | small, S | From notes: Excel/CSV by region, [page](https://nhfr.doh.gov.ph/VActivefacilitiesList) not live-checked; coordinates unconfirmed |
| B4 | **DepEd school list** (names, level, public/private) via OSM and the TeacherPH aggregator | Student counts per school as school-trip attractors; 155,524 learners city-wide in SY2024-25 | Replace modelled `students` per zone with school-level seats | Aggregator licence unclear; official enrolment is not open | S-M | From notes: [TeacherPH](https://www.teacherph.com/schools/divisions/bacolod-city) is a third party built from DepEd data |
| B5 | **Sentinel-2 / Landsat 8-9** derived layers: NDVI (greenness), land surface temperature, built-up change | Heat and vegetation exposure by barangay; change detection for new construction | New layers and a "Heat and green" report | Copernicus and USGS data are free and open (from memory) | needs cloud masking or GEE, M-L | From memory |
| B6 | **JRC Global Surface Water** | Where water has actually been seen: rivers, ponds, seasonal flooding | Cross-check for A1; fill gaps where NOAH has no map | free and open (from memory) | small, S | From memory |
| B7 | **DONE (as HREA, for electricity access, not commercial activity)** **VIIRS annual nighttime lights** (about 500 m) | Economic activity proxy for commercial attraction by barangay | Weight for "other" trips; sanity check on jobs | Described as public domain on [Earth Engine](https://developers.google.com/earth-engine/datasets/catalog/NOAA_VIIRS_DNB_ANNUAL_V22); EOG may need a free account | small, S | Checked on that page; confirm terms at [eogdata.mines.edu](https://eogdata.mines.edu/products/vnl/) |
| B8 | **Microsoft ML footprints and Google Open Buildings V3** | Footprint completeness check against Overture | Per-barangay count comparison; flag areas where Overture misses buildings | Microsoft CDLA Permissive 2.0; Google CC BY 4.0 or ODbL | large downloads, M | From notes. Overture already merges both, so the gain is a check, not new buildings |

### C. Need a request or manual work (free, not downloadable)

| # | Dataset | Why it matters | How |
|---|---|---|---|
| C1 | **Bacolod business permits (BPLO)**, 24,690 businesses in 2024 | The only way to get real jobs and business counts by barangay | FOI request via foi.gov.ph or a letter to BPLO; barangay address is almost certainly recorded |
| C2 | **CLUP 2017-2026 zoning map** (public PDFs on bacolodcity.gov.ph) | Official zones for commercial, industrial, institutional | Digitise the zoning map or request GIS from CPDO; intersect with barangays |
| C3 | **LPTRP jeepney routes** (24 routes, 1,099 units, City Ordinance 966 of 2021) | Route geometry for a public transport layer and mode-split validation | No open file found ([search](https://newsinfo.inquirer.net/2059014/comprehensive-profiling-of-puj-operators-underway-in-bacolod-city)); ask LTFRB Region 6 or CPDO, or digitise from consultation documents. The UP NCTS SimEx team (TSSP 2023) used route data and could be contacted |
| C4 | **Traffic counts (DPWH, City Traffic office, UP NCTS)** | The one thing that would let us calibrate the simulation | Request; even a handful of screenline counts would help |
| C5 | **NAMRIA barangay boundaries** | Official boundaries to replace OSM relations | Geoportal download or FOI; licence not confirmed (from notes) |
| C6 | **PSA barangay-level tables** (education, labour) | Real student and worker counts per barangay | PSA special tabulation request. Partly covered: LFS province totals and regional industry shares now drive the `employment` stage; a province-level industry table (CPH 2020 gainful workers) and the Census of Agriculture and Fisheries would replace the regional proxy and give a sourced farm-labour density |

### D. Considered and not recommended

| Dataset | Why not |
|---|---|
| LandScan, GPWv4 | Too coarse (about 1 km) to improve on PSA barangay counts (from notes) |
| Kontur population | A blend of other products at 400 m; no gain over WorldPop or HRSL |
| Meta Relative Wealth Index | Non-commercial licence (from memory) and about 2.4 km cells |
| Google Popular Times, Google Maps traffic | Terms forbid scraping; not free to store |
| Uber Movement | Discontinued (from memory) |

---

## 4. Suggested order

1. **A1 flood hazard** and **A2 road attributes**: they fix the two weakest claims we currently make (flood exposure, congestion on named streets).
2. **A3 population grid** then **A5**: makes the trip-purpose and origin weighting follow real residents, and lets us validate the classifier.
3. **A4 land cover** and **B1 heights**: improve classification and the 3D model; do B1 only after checking its licence.
4. Send the **C1, C3, C4 requests now**, because they take weeks and unlock calibration.
5. **B2 to B8** as time allows.

## 5. Conventions for adding a layer

- One script per source in `scripts/`, run with `uv run python -I` when it reads downloaded files, with a unit test that does not need the download.
- Raw downloads go in `data/<source>/` (untrusted input, not served); only the small derived file goes in `public/data/<place>/`.
- Write the source, licence and date into the output JSON `meta`, and add a row to section 1 of this file.
- Take the place from `scripts/place.py` (`PLACE = current_place()`), never a hard-coded bbox or city name.
- Add a `Stage` to `scripts/pipeline.py` with its dependencies, raw inputs and outputs.
- Anything modelled rather than measured gets a caveat in the UI and in any report that uses it.
