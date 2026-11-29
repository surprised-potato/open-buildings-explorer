import fs from 'node:fs';
import { parseDemandMatrix, type DemandMatrix, type DemandMatrixMeta } from '../../demand/odSampler';

/** The travel model's matrix for a place from public/data/<slug>/ (null if the model has not run). */
export function demandFromDisk(dir: string): DemandMatrix | null {
  const bin = `${dir.replace(/\/$/, '')}/demand_od.bin`;
  const json = `${dir.replace(/\/$/, '')}/demand_od.json`;
  if (!fs.existsSync(bin) || !fs.existsSync(json)) return null;
  const b = fs.readFileSync(bin);
  return parseDemandMatrix(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    JSON.parse(fs.readFileSync(json, 'utf-8')) as DemandMatrixMeta);
}
