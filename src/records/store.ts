/**
 * Public entry point for user-encoded CRUD records. Split by concern:
 *   state.ts      reactive store, storage adapter, envelope helpers
 *   crud.ts       load / create / update / revert / import, UI mode toggles
 *   drawTool.ts   3D building draw / edit / split / delete
 *   exporters.ts  JSON bundle, GeoJSON, CSV
 * Records persist per LGU in IndexedDB (repository.ts) and follow the active place.
 */
export {
  getRecordsState,
  setRecordRepository,
  subscribeRecords,
  useRecordsState,
  type BuildingDrawState,
  type BuildingDrawTool,
  type PlacePinSpec,
  type RecordsState,
} from './state';
export * from './crud';
export * from './drawTool';
export * from './exporters';
