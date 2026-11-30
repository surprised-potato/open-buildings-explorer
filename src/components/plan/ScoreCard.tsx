/** The scenario's scoring function: weights, presets and how the last comparison scored. */
import { useMemo } from 'react';
import { setUtility, type PlanState } from '../../scenario/store';
import { DEFAULT_UTILITY, type UtilityWeights } from '../../scenario/types';
import { UTILITY_LABELS, UTILITY_PRESETS, computeUtility, rankTerms } from '../../scenario/utility';
import { STATUS } from '../../theme/palette';

const KEYS = Object.keys(DEFAULT_UTILITY) as Array<keyof UtilityWeights>;

export function ScoreCard({ st }: { st: PlanState }) {
  const weights = { ...DEFAULT_UTILITY, ...(st.scenario?.utility?.weights ?? {}) };
  const preset = UTILITY_PRESETS.find((p) => KEYS.every((k) => p.weights[k] === weights[k]))?.id ?? 'custom';
  const done = st.compare.status === 'done';
  const nz = st.base?.meta.zones.length ?? 0;
  const result = useMemo(
    () => (done ? computeUtility(st.compare.deltas, st.applied?.diagnostics.unreachablePairs.length ?? 0, Math.max(1, nz * (nz - 1)), { weights }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [done, st.compare.deltas, st.applied, nz, st.scenario?.utility]
  );
  const ranked = result ? rankTerms(result).filter((t) => t.weight > 0) : [];
  const maxAbs = Math.max(1e-9, ...ranked.map((t) => Math.abs(t.contribution)));

  return (
    <section className="layer-card" aria-label="Scenario score">
      <details open={done}>
        <summary className="section-label" style={{ cursor: 'pointer', margin: 0 }}>
          Score
          {result && (
            <span style={{ marginLeft: 8, color: result.score >= 0 ? STATUS.good : STATUS.critical, fontWeight: 700 }}>
              {result.score > 0 ? '+' : ''}
              {result.score.toFixed(1)}
            </span>
          )}
        </summary>
        <p style={{ fontSize: 11, color: 'var(--text-secondary)', margin: '6px 0' }}>
          How good is this scenario compared with today? Each measure’s change is multiplied by its weight and added up; a higher score is better, and 0 means no change. Weights are saved with the scenario.
        </p>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11, marginBottom: 6 }}>
          Preset
          <select
            className="select-input"
            value={preset}
            style={{ flex: 1, fontSize: 11 }}
            onChange={(e) => {
              const p = UTILITY_PRESETS.find((x) => x.id === e.target.value);
              if (p) setUtility({ weights: { ...p.weights } });
            }}
          >
            {preset === 'custom' && <option value="custom">Custom</option>}
            {UTILITY_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <div style={{ display: 'grid', gap: 4 }}>
          {KEYS.map((k) => (
            <label key={k} title={UTILITY_LABELS[k].help} style={{ display: 'grid', gridTemplateColumns: '112px 1fr 22px', gap: 6, alignItems: 'center', fontSize: 11 }}>
              <span>{UTILITY_LABELS[k].label}</span>
              <input
                type="range"
                min={0}
                max={20}
                step={1}
                value={weights[k]}
                aria-label={`${UTILITY_LABELS[k].label} weight`}
                onChange={(e) => setUtility({ weights: { ...weights, [k]: Number(e.target.value) } })}
              />
              <span style={{ textAlign: 'right' }}>{weights[k]}</span>
            </label>
          ))}
        </div>
        {result ? (
          <div style={{ marginTop: 8, display: 'grid', gap: 3 }} aria-label="What moved the score">
            {ranked.map((t) => (
              <div key={t.key} title={t.detail} style={{ display: 'grid', gridTemplateColumns: '112px 1fr 44px', gap: 6, alignItems: 'center', fontSize: 11 }}>
                <span>{t.label}</span>
                <span style={{ position: 'relative', height: 8, background: 'var(--border-subtle)', borderRadius: 2 }}>
                  <span
                    style={{
                      position: 'absolute',
                      top: 0,
                      bottom: 0,
                      left: t.contribution >= 0 ? '50%' : `${50 - (50 * Math.abs(t.contribution)) / maxAbs}%`,
                      width: `${(50 * Math.abs(t.contribution)) / maxAbs}%`,
                      background: t.contribution >= 0 ? STATUS.good : STATUS.critical,
                      borderRadius: 2,
                    }}
                  />
                </span>
                <span style={{ textAlign: 'right', fontWeight: 600 }}>
                  {t.contribution > 0 ? '+' : ''}
                  {t.contribution.toFixed(1)}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: '8px 0 0' }}>Run “Compare AM peak” to score this scenario.</p>
        )}
      </details>
    </section>
  );
}
