# Traffic scenarios

Each file is one scenario: an ordered list of edits to a place's simulation network. The format is defined
in `src/scenario/types.ts` (`Scenario`, `ScenarioEdit`) and applied by `src/scenario/applyScenario.ts` in the
browser.

- `close`: closes roads (inventory `segments` or simulation `edges`), optionally only for some `modes`.
- `modify`: changes `lanesPerDir`, `speedKmh`, `oneway` (`forward` / `backward` / `both`) or `capacityFactor`.
- `addRoad`: adds a road, bridge or tunnel between two ends snapped to a node (`{"node": n}`) or part-way
  along an edge (`{"edge": e, "t": 0.4}`).
- `signal`: adds, removes or retimes the traffic signal at a simulation node (older form; `junction` covers it).
- `junction`: sets how a simulation node is controlled (`control`: `signal`, `priority`, `allway-stop`, `yield`
  or `uncontrolled`), per approach (`approaches[]`, the edge that ends at the node) which turns are banned
  (`banTurns`: `left`, `straight`, `right`, `u`, classified by angle) and whether it has priority (`priority`:
  `major` or `minor`), and the signal timing (`cycleSec`, `greenSplitsSec`). One edit per junction replaces
  earlier ones in the app.
- `direction`: makes roads one-way along (`ab`) or against (`ba`) the OSM drawing direction, or two-way (`both`).
- Every edit may carry `"enabled": false` to keep it in the file without applying it.
- `utility`: how the scenario is scored (`weights` for `tripTime`, `signalDelay`, `congestedLinks`, `speed`,
  `tripLength`, `unreachable`; see `src/scenario/utility.ts`). `U = -sum(weight x change in %)`, higher is better.

Examples for Bacolod: `river-bridges-closed.json` (closures) and `junction-controls.json` (turn bans, stops, give way, a one-way street and a utility).

Segment ids refer to `public/data/<place>/road_inventory.json`, and node and edge ids to that place's
`mobility_network.bin`. `base` records the network size the scenario was drawn on, and the app warns when it
no longer matches (after an OSM refresh).

## In the app

Open the **Plan** view (key 5). Pick roads or junctions on the map with the Select (V), Close (C), Direction
(D), Junction (J), New road (R) and Lanes (L) tools; Esc leaves the tool. The Junction tool shows each approach
with its turns (click an arrow to ban or allow it), priority, the control type and the signal timing. Changed
junctions show their control on the map, banned turns are red dashed paths, and one-way roads carry arrows.

The **Lane Detail** layer (on in the Plan view, zoom 16 and closer) draws every road lane by lane from SVG
textures, with junction plates, stop lines, give-way teeth, zebra crossings at signals and painted arrows showing
which turns each lane may make (the simulation's lane rules, without banned turns). The picked junction and edited
junctions get TM:PE-style signs on each approach: click the control sign to cycle the control, or a turn sign to ban
or allow that turn; greyed signs (lane changing, blocked junction, crossing, turn on red) are not modelled. Signal
junctions show a head, a counter and a "change mode" button (`signalMode: "split"` draws one arrow head per turn
group; display only). The inspector's "Lane reachability" picks an exit and colours each upstream lane green
(reaches it without changing lanes) or red; hovering a painted arrow shows where that approach's lanes go. In
Simulate, the panels show the live aspect and seconds left, and a followed vehicle shows its planned lanes.

Edits can be switched off with their checkbox to test the scenario without them. The **Score** card sets the
weights of the scoring function and, after a comparison, shows what moved the score. Every edit re-routes the network at once, and the panel lists barangay pairs that lose their
connection. **Compare AM peak** runs today's network and the scenario through the same morning simulation
and shows the change in trip time, congestion and signal delay, plus a map of where traffic moves.
**Run in Simulate** makes the live simulation use the scenario network. **Save** downloads the scenario as
a JSON file. Example files in this folder appear under "Load an example" for their place. The current draft
is kept in the browser between visits.

## Offline equilibrium check

```
npm run scenario -- --place bacolod scenarios/bacolod/river-bridges-closed.json
```

`scripts/run_scenario.py` applies the same file to the calibrated trafficsim state. It uses the same edit
rules as the browser and maps the browser's node, edge and segment ids onto the state by OSM position. It
then runs the vendored Frank-Wolfe user-equilibrium assignment (BPR, logit mode choice) for the AM and PM
peak hours on today's network and on the scenario. The results go to `build/<place>/scenarios/<id>/`:

- `report.json`: PCU-hours, PCU-km, average speed, links over capacity, unreachable trips, mode trips, and
  the links that gain or lose the most traffic, by street.
- `link_flows.npz`: the flow on every link.

Signal retiming, turn bans and the delay of stop and give-way signs have no effect in a static assignment, and the
report counts them as ignored (`retimed_ignored`, `turn_bans_ignored`, `controls_ignored`). Each period also
carries a `utility` score computed with the scenario's weights on the measures an assignment has (PCU-hours,
speed, links at V/C of 0.85 or more, unreachable trips; signal delay and trip length score 0).
