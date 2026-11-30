/// <reference lib="webworker" />
/** Web Worker entry: runs the lane engine off the main thread (see workerRunner.ts). */
import { createLaneWorkerHandler, type LaneWorkerMessage } from './workerRunner';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const handle = createLaneWorkerHandler((msg, transfer) => scope.postMessage(msg, transfer));
scope.onmessage = (ev: MessageEvent<LaneWorkerMessage>) => handle(ev.data);
