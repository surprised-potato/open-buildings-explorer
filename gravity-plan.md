# Plan: a three-tier, province-wide gravity model

Status: proposal, nothing built yet. Written 2026-11-27. Goes with `pipeline-plan.md`, which brings all 32 Negros Occidental LGUs (662 barangays, 3.22 M people) into the twin.

## 1. Goal

Every trip starts at a building and ends at a building, anywhere in the province. Trips fall into three tiers, each with its own distance behaviour:

| Tier | Trip | Example | Main modes |
|---|---|---|---|
| **T1 · Intra-barangay** | building → building, same barangay | home → sari-sari store, elementary school | walk, tricycle |
| **T2 · Inter-barangay** | building → building, different barangay, same LGU | Alangilan → downtown office | jeepney, motorcycle, tricycle |
| **T3 · Inter-LGU** | building → building, different LGU | Talisay home → Bacolod job; Kabankalan → Bacolod college | bus, jeepney, motorcycle, car |

The model has to run for the whole province, not only for one city.

## 2. What exists today

Bacolod already runs a building-level gravity model, but only inside one LGU:

- **Zone model:** `buildGravityModel` (`src/utils/mobilitySim.ts:379`) is a doubly constrained, Furness-balanced gravity over the 61 barangays.
  - Deterrence is `f(d) = d^-β · e^(-d/λ)`, using road-distance skims (`od_km`).
  - Purposes and decay: HBW β 1.3, HBE β 1.8, HBO β 1.5, with λ = 3 km.
  - The diagonal (intrazonal) uses `0.5 · nn_km` as the distance.
- **Building picks:** `selectBuildingTrip` (`mobilitySim.ts:985`) first samples a home building from age-based production.
  - It then picks the destination barangay from that building's own location.
  - Last, it picks a destination building out of 8 candidates, weighted by distance decay.
  - Tier 1 and tier 2 therefore exist already, but as one blended model: intrazonal trips are just the diagonal, with the same β.
- **Network format (the blocker for the province):**
  - Node and edge indices are `Uint16` (`export_trafficsim_network.py:1027`), so a network is capped at 65,535 nodes.
  - Routing keeps one shortest-path tree per zone, per profile, per node, in each direction (`from_hub_prev_edge` / `to_hub_next_edge`). That costs `3 × nZones × nNodes × 2 B × 2` bytes.
  - Bacolod: 13,429 nodes and 61 zones, about 10 MB, which is fine. Province: 662 zones and at least 5–20× the nodes (to be measured in the pipeline-plan pilots). Even at 5× (about 67k nodes) that is over 500 MB, so one flat province network is not workable.
- **Demand:** `build_barangay_demand.py` gives trips per barangay from PSA age bands × JICA Metro Cebu trip rates. Outside Bacolod, jobs and students are population × Bacolod's per-resident ratios, which `build_road_network.py` records as an assumption.
- **Nothing crosses an LGU boundary today.** Each place's simulation is closed. Talisay residents who work in Bacolod don't exist in either model.

## 3. Design

### 3.1 One matrix, three tiers

Don't build three separate models. Build **one province-wide barangay × barangay trip matrix per purpose**: 662 × 662, about 438k cells, which numpy solves in seconds. Give it **tier-specific deterrence**:

```
T_ij = a_i · b_j · P_i · A_j · f_tier(i,j)(c_ij) · K_tier(i,j)

tier(i,j) = T1 if i == j
            T2 if lgu(i) == lgu(j)
            T3 otherwise

f_t(c) = c^-β_t · e^(-c/λ_t)      c = generalized cost (road km, later travel time)
K_t    = tier friction factor (K_T1, K_T2 = 1, K_T3 = boundary penalty)
```

- **Why one matrix:** the tiers compete for the same trips. If a Talisay resident gets a job in Bacolod, that trip is no longer an internal Talisay trip. Doubly constraining all three tiers together keeps that consistent: each barangay's productions are spent exactly once, and each destination's attractions are filled exactly once.
- **Tier shares are outputs, not inputs:** they are calibrated through β_t, λ_t and K_t against targets (3.5).
- **Nesting:** a tier is just a partition of the same matrix, so you can sample in steps:
  1. destination LGU (T3, or "stay"),
  2. then barangay (T2, or "stay"),
  3. then building (T1 decay inside the barangay).

  Each step uses a small cumulative table, so sampling stays fast.

### 3.2 Tier 1: building to building inside one barangay

The diagonal of the matrix fixes **how many** trips stay inside a barangay. **Where** they go is decided at building level:

- **Destination building:** drawn from K candidates, weighted by the building's role weight × `f_T1(d_bb)`, where `d_bb` is straight-line × local circuity.
  - T1 gets its own steeper decay: β_T1 about 2–2.5, or a pure exponential with λ_T1 about 0.8 km.
  - This replaces the current shared β plus the `INTRAZONAL_MIN_KM` floor.
- **Matrix distance for the diagonal:** the mean building-to-building distance in the barangay, computed in the pipeline from building centroids weighted by role (home → work/school/other). It replaces `0.5 · nn_km`, which fits poorly for big rural barangays several kilometres across.
- **Large rural barangays:** split building selection into **sitio clusters**. Use a k-means on building centroids, about 1 cluster per 2 km², so trips favour the near cluster, not just any building in the barangay. This is pipeline-only and adds no new zones.

### 3.3 Tier 2: between barangays inside one LGU

This is today's model, kept and moved into the provincial solve:

- Same production (`prod` by age), same attraction blend (zone totals vs building role weights, `attrBlend`), same building-level pick from the home building's location.
- Bacolod's current β per purpose becomes the **starting point** for T2 everywhere, with λ_T2 starting at 3 km.
- **Regression gate:** with T3 switched off, Bacolod's T2 trip-length distribution and intra-zone share must match today's output within 2%.

### 3.4 Tier 3: between LGUs, still building to building

- **Attractions:** T3 needs attractions that capture regional pull. Bacolod is the provincial centre (Capitol, hospitals, colleges, malls, port, airport via Silay).
  - Split HBE into **basic** (elementary and high school, local only: T3 attraction near zero) and **tertiary** (colleges, strongly T3).
  - Add an **HBO-regional** attraction from POI classes such as hospitals, malls and government offices (from `econ_pois.json`).
  - This adds two purpose rows; trip totals per person stay the same.
- **Cost:** T3 cost is the composed trunk route (3.6), with a slower decay: β_T3 about 1.0–1.5 and λ_T3 about 25–40 km.
- **Boundary friction:** K_T3 under 1 absorbs the real-world effect that people prefer their own town's services beyond what distance explains.
- **Building pick at the destination:** choose the barangay from `b_j A_j f_T3(c)`, measured from the **entry gateway**, not from the origin building, because past the town line the trunk route dominates. Then choose the building by role weight × local decay from the gateway.

### 3.5 Calibration targets

There is no household travel survey for Negros, so the targets mix borrowed studies with local proxies. Every one is written into `build/_region/gravity_report.json`, so the assumptions are visible.

| Target | Source | Calibrates |
|---|---|---|
| Trip-length distribution by purpose | JICA Metro Cebu HIS 2014 (already used for trip rates); Bacolod's calibrated state | β_T2, λ_T2 |
| Intra-barangay share by area type (urban core / suburban / rural) | assumed bands, e.g. 15–25 % urban, 30–50 % rural | β_T1, K_T1 |
| LGU self-containment for HBW (share of workers working in their own LGU) | assumed 85–95 % for distant towns, 60–75 % for metro neighbours (Talisay, Silay, Bago, Murcia) | K_T3, β_T3 |
| Daily inter-town flows on national roads | **DPWH AADT traffic counts** on national roads, if obtainable (to verify) | λ_T3, validation |
| Bus/jeepney corridors | OSM route relations already extracted (`transport_osm.json`) | sanity check of T3 corridors |

Calibration loop: a Python solver adjusts (β_t, λ_t, K_t) per purpose to minimise the squared error against the targets. The QA gate fails if any band is missed.

### 3.6 Network: local networks plus a provincial trunk

Since one flat province graph is ruled out (section 2), use a two-level network:

- **Local networks per LGU:** unchanged format, each under 65k nodes, with trees per barangay hub, as today.
  - Add **gateway nodes**: the nodes where a trunk road crosses the LGU boundary, plus the poblacion terminal.
  - Each LGU's tree table gains about 2–8 gateway "zones". That is cheap, and local legs to and from gateways reuse the existing route assembly.
- **Provincial trunk graph:** OSM motorway, trunk, primary and secondary roads, plus the tertiary links that connect each poblacion, simplified to degree-2-free chains.
  - Estimated at under 15k nodes, which fits `Uint16`. Measure it.
  - Trees run per gateway, not per barangay: about 32 LGUs × ~5 gateways = ~160 trees, roughly 4–8 MB.
  - New file: `public/data/_province/trunk_network.bin`, in the same layout as `mobility_network.bin`.
- **Composed skims (pipeline):**
  - `c_ij = min over gateway pairs (g, h) of local_i→g + trunk_g→h + local_h→j`, for all cross-LGU barangay pairs.
  - Stored as a 662 × 662 `Float32` matrix (1.75 MB) for calibration, plus the chosen gateway pair for each LGU pair (32 × 32) for routing.
- **Inter-LGU route at run time:** local leg (origin building → exit gateway) + trunk leg + local leg (entry gateway → destination building).

### 3.7 Running a province-sized simulation

The province makes about 9.6 M trips a day (3.22 M people × 2.97). The browser sim draws about 25k agents. So the province view and the city view show different detail, at one consistent sampling scale:

- **Province view (zoomed out):** only T3 agents, on the trunk graph, sampled from the provincial matrix. Local legs are compressed into a short fade in or out at the gateway. KPIs: inter-town flows, corridor volumes, congested trunk links.
- **LGU view (zoomed in, one or more LGUs loaded):** the full T1 + T2 simulation for the loaded LGUs, as today, **plus** every T3 trip with an end in a loaded LGU.
  - That T3 trip appears or disappears at its gateway, so Bacolod's morning rush now includes Talisay and Silay commuters arriving on Lacson.
  - If both ends are loaded (Bacolod + Talisay together), the trip runs end to end.
- **Background traffic:** the pipeline runs one static assignment of the full provincial matrix (`vendor/trafficsim` engine `assign`). Every link gets a volume by hour band.
  - The browser adds this volume to the congestion of links that aren't carrying simulated agents, so congestion on the trunk is right even when only one LGU is loaded.
- **Lazy loading:** the local network and buildings for an LGU load only when the camera enters it. That fits the 1 GB Pages budget, where each LGU is already its own folder.
- **Long trips:** T3 trips can take 1–4 h (Sipalay → Bacolod is about 190 km). The diurnal curve gets earlier departures by distance, and agents keep their slot until they arrive.

### 3.8 Data products

| File | Size (est.) | Contents |
|---|---|---|
| `public/data/_province/zones.json` | ~0.5 MB | 662 barangays: LGU, P by purpose, A by purpose, area type, gateways |
| `public/data/_province/od_<purpose>.bin` | ~1–2 MB total | Sparse destination CDFs per origin barangay: top destinations covering 99.5 % of the mass, `Uint16` zone + `Float32` cumulative |
| `public/data/_province/trunk_network.bin` | ~4–8 MB | Trunk graph + gateway trees |
| `public/data/_province/background_flows.bin` | ~1 MB | Link volume by hour band, trunk and local |
| `public/data/<lgu>/mobility_*.bin` | as today | + gateway zones in tree tables |
| `build/_region/gravity_report.json` | – | Targets, fitted parameters, tier shares by LGU, assumptions |

## 4. Phases

1. **Provincial zone table and attractions (Python).**
   - Assemble the 662-barangay table from each LGU's demand, demographics and buildings. Split HBE into basic and tertiary; add HBO-regional from POIs. Replace the "population × Bacolod ratio" jobs with building work-weights scaled to a province jobs total.
   - Acceptance: totals match PSA population; the Bacolod rows equal today's `mobility_zones.json` values.
2. **Trunk graph, gateways and composed skims (Python).** Build these from the Geofabrik province extract.
   - Acceptance: no barangay pair is unreachable; the trunk has under 65k nodes; spot-check 10 town pairs against a mapping service's road distance, within 10 %.
   - This depends on pipeline-plan phase 2 (local networks for the pilot LGUs).
3. **Three-tier solver and calibration (Python, `scripts/build_province_gravity.py`).** Doubly constrained solve with tier-specific deterrence; calibrate to 3.5; export the sparse OD CDFs and the report.
   - Acceptance: the targets in 3.5 are met; the Bacolod-only T2 regression holds; the solve finishes in under 60 s.
4. **Browser sampler.** Replace the per-LGU zone gravity with nested sampling from the provincial OD tables (LGU → barangay → building), plus the new T1 decay and sitio clusters.
   - Acceptance: with only Bacolod loaded and T3 off, the existing tests (`mobilitySim.test.ts`, `tripGeneration.test.ts`, `purposeMix.test.ts`, `mobilityBench.test.ts`) pass with tolerance updates only. The spawn cost stays inside the current bench budget.
5. **Cross-LGU routing and multi-LGU loading.** Gateway stitching, trunk routes, agents entering and leaving at gateways, loading two LGUs at once.
   - Acceptance: with Bacolod + Talisay loaded, a Talisay → Bacolod commuter runs building to building; traveller card shows both LGUs.
6. **Province view, background flows, KPIs and reports.** The zoomed-out T3 layer, background congestion, inter-town flow KPIs, and a "Province mobility" report section with tier shares per LGU and the top corridors.
7. **Validation and sensitivity.** Compare against DPWH counts where obtained. Report how tier shares move with ±25 % on β_T3, λ_T3 and K_T3, and show the bands in the UI.

Phases 1–3 are pure pipeline work and can start once the pilot LGUs have local networks. Phase 4 can be built against Bacolod alone, using a provincial table that has only Bacolod rows.

## 5. Risks

- **Calibration data is thin.** Tier-3 shares rest on assumed self-containment bands unless DPWH counts (or a PSA place-of-work table) can be found. Report T3 results with their bands, not as point values.
- **Jobs outside Bacolod are estimated.** Building work-weights from sparse rural OSM may undercount sugar mills and haciendas, which are big rural employers. A land-cover "cropland jobs" term may be needed. (Done December 2026: the `employment` stage puts agriculture and fishing jobs on WorldCover cropland and shore cells; see docs/employment-methodology.md.)
- **Gateway simplification:** routes are forced through fixed gateways, so a minor road between two towns that the trunk skips will be under-used. Mitigation: include tertiary connectors, and check that no barangay's nearest exit is through another LGU's interior.
- **Browser cost:** loading two or three big LGUs at once (Bacolod + Talisay + Silay) roughly triples the building tables. Measure against the phone budget before promising multi-LGU on mobile.

## 6. Decisions needed

1. **Calibration targets:** accept the assumed bands in 3.5 to start, or first spend time looking for DPWH AADT or PSA commuting data?
2. **Purposes:** OK to split HBE (basic vs tertiary) and add HBO-regional? This changes the purpose list the UI shows.
3. **Modes:** add a separate **provincial bus** mode (Ceres-type, different cost and occupancy) for T3, or treat it as `puv`?
4. **First release scope:** a metro-Bacolod cluster first (Bacolod, Talisay, Silay, Bago, Murcia: the existing `simulation_region: metro-bacolod`), then the full province? Or straight to all 32?
