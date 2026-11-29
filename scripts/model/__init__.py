"""The province travel model: one four-step demand model for every barangay in Negros Occidental.

  network.py      province road network, stitched from each LGU's simulation state (same lanes and capacity)
  skims.py        zone-to-zone time, distance and cost per mode, with intrazonal values from buildings
  generation.py   productions and attractions per barangay and purpose
  mode_choice.py  nested logit and its logsums
  distribution.py doubly constrained gravity with tier K-factors on the logsum cost
  time_of_day.py  hourly factors, PA -> OD
  assign.py       PCU-weighted Frank-Wolfe user equilibrium
  subarea.py      per-LGU matrices with gateway zones, and background link volumes
  run_model.py    the feedback loop, the report and every output
See the integrated travel model plan; every assumption is written to model_report.json.
"""
