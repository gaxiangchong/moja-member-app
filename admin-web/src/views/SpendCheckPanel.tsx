import { useState } from 'react';
import {
  applyMemberSpendRecalc,
  previewMemberSpendRecalc,
  type SpendRecalcResult,
} from '../api';

function formatRm(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  return `${sign}RM ${(Math.abs(cents) / 100).toLocaleString('en-MY', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Repairs the Spent column. Every member's lifetime spend is a running total,
 * added to as they buy, so it drifts: receipts taken in before in-store sales
 * were counted are missing from it, and an order cancelled after payment is
 * never taken back out. Checking is read-only; the fix is a separate press.
 */
export function SpendCheckPanel({ onRepaired }: { onRepaired: () => void }) {
  const [preview, setPreview] = useState<SpendRecalcResult | null>(null);
  const [applied, setApplied] = useState<SpendRecalcResult | null>(null);
  const [busy, setBusy] = useState<'check' | 'fix' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function check() {
    setBusy('check');
    setError(null);
    setApplied(null);
    try {
      setPreview(await previewMemberSpendRecalc());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check');
    } finally {
      setBusy(null);
    }
  }

  async function fix() {
    setBusy('fix');
    setError(null);
    try {
      const result = await applyMemberSpendRecalc();
      setApplied(result);
      setPreview(null);
      onRepaired();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not fix');
    } finally {
      setBusy(null);
    }
  }

  const outOfDate = preview && preview.membersCorrected > 0;

  return (
    <section className="panel">
      <div className="panelHead">
        <div>
          <h2 className="panelTitle">Check the Spent column</h2>
          <p className="viewMuted" style={{ margin: '4px 0 0' }}>
            Each member's spend is added up as they buy, in store and online. Checking compares every member's
            total against their receipts and orders. It changes nothing until you press Fix.
          </p>
        </div>
        <button
          type="button"
          className="toolbarButton toolbarButton--primary"
          disabled={busy !== null}
          onClick={() => void check()}
        >
          {busy === 'check' ? 'Checking…' : 'Check'}
        </button>
      </div>

      {error ? <p className="viewError">{error}</p> : null}

      {preview && !outOfDate ? (
        <p className="viewMuted" style={{ marginBottom: 0 }}>
          All {preview.membersChecked.toLocaleString()} members are correct. Nothing to fix.
        </p>
      ) : null}

      {preview && outOfDate ? (
        <>
          <p style={{ margin: '12px 0 0' }}>
            <strong>{preview.membersCorrected.toLocaleString()}</strong> of{' '}
            {preview.membersChecked.toLocaleString()} members are wrong, by{' '}
            <strong>{formatRm(preview.differenceCents)}</strong> in total.
          </p>
          <table className="dataTable" style={{ marginTop: 12 }}>
            <thead>
              <tr>
                <th>Member</th>
                <th>Shown now</th>
                <th>Really spent</th>
                <th>Difference</th>
              </tr>
            </thead>
            <tbody>
              {preview.sample.map((c) => (
                <tr key={c.customerId}>
                  <td>
                    {c.displayName || 'No name yet'}
                    <small className="cellSub"> {c.phoneE164}</small>
                  </td>
                  <td className="gridNumeric">{formatRm(c.storedCents)}</td>
                  <td className="gridNumeric">{formatRm(c.actualCents)}</td>
                  <td className="gridNumeric">
                    <span className={c.differenceCents >= 0 ? 'statUp' : 'statDown'}>
                      {c.differenceCents >= 0 ? '+' : ''}
                      {formatRm(c.differenceCents)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {preview.membersCorrected > preview.sample.length ? (
            <p className="viewMuted">
              The {preview.sample.length} largest are shown; {preview.membersCorrected - preview.sample.length} more
              will be fixed too.
            </p>
          ) : null}
          <button
            type="button"
            className="toolbarButton toolbarButton--primary"
            disabled={busy !== null}
            onClick={() => void fix()}
            style={{ marginTop: 12 }}
          >
            {busy === 'fix'
              ? 'Fixing…'
              : `Fix ${preview.membersCorrected.toLocaleString()} member${
                  preview.membersCorrected === 1 ? '' : 's'
                }`}
          </button>
        </>
      ) : null}

      {applied ? (
        <p style={{ marginBottom: 0 }}>
          Fixed {applied.membersCorrected.toLocaleString()} member
          {applied.membersCorrected === 1 ? '' : 's'}. The Spent column, and sorting and filtering on it, now match
          what they really spent.
        </p>
      ) : null}
    </section>
  );
}
