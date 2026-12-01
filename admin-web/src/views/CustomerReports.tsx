import { useEffect, useState } from 'react';
import { fetchCustomerReport, type CustomerReport } from '../api';

function formatRm(cents: number): string {
  return `RM ${(cents / 100).toLocaleString('en-MY', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function share(part: number, whole: number): string {
  if (whole <= 0) return '0%';
  return `${Math.round((part / whole) * 100)}%`;
}

/** A labelled row with a bar as wide as its share of the largest row. */
function BarRow({
  label,
  value,
  max,
  note,
}: {
  label: string;
  value: number;
  max: number;
  note?: string;
}) {
  return (
    <div className="hbarRow">
      <span className="hbarLabel">{label}</span>
      <span className="hbarValue">
        {value.toLocaleString()}
        {note ? <small className="cellSub"> {note}</small> : null}
      </span>
      <div className="hbarTrack">
        <div
          className="hbarFill"
          style={{ width: `${max > 0 ? Math.max(2, (value / max) * 100) : 0}%` }}
        />
      </div>
    </div>
  );
}

const TIER_LABEL: Record<string, string> = {
  platinum: 'Platinum',
  gold: 'Gold',
  silver: 'Silver',
};

/**
 * The questions the member list cannot answer, because they are about the
 * membership as a whole: how spend is spread, which channels people buy
 * through, and how many of them a campaign can actually reach.
 */
export function CustomerReports() {
  const [report, setReport] = useState<CustomerReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchCustomerReport()
      .then((r) => {
        if (!cancelled) setReport(r);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load the report');
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) return <p className="viewError">{error}</p>;
  if (!report) return <p className="viewMuted">Loading…</p>;

  const { spend, channels, reachability, members } = report;
  const bandMax = Math.max(1, ...spend.bands.map((b) => b.members));
  const channelRows = [
    { label: 'In store only', value: channels.inStoreOnly },
    { label: 'Online only', value: channels.onlineOnly },
    { label: 'Both', value: channels.both },
    { label: 'Not bought yet', value: channels.neither },
  ];
  const channelMax = Math.max(1, ...channelRows.map((r) => r.value));

  return (
    <div className="viewStack">
      <section className="panel">
        <div className="panelHead">
          <div>
            <h2 className="panelTitle">Customer reports</h2>
            <p className="viewMuted" style={{ margin: '4px 0 0' }}>
              Across {members.toLocaleString()} members, suspended accounts aside. Spend is the same figure the
              Spent column shows — in store and online together.
            </p>
          </div>
        </div>
      </section>

      <section className="panel">
        <h2 className="panelTitle">How much members spend</h2>
        <section className="statStrip statStrip--3" style={{ marginTop: 12 }}>
          <div>
            <b>{spend.buyers.toLocaleString()}</b>
            <span>have bought ({share(spend.buyers, members)} of members)</span>
          </div>
          <div>
            <b>{formatRm(spend.medianPerBuyerCents)}</b>
            <span>median spend per buyer</span>
          </div>
          <div>
            <b>{spend.topTenthSharePercent}%</b>
            <span>of spend from the top tenth</span>
          </div>
        </section>
        <div className="hbarPanel" style={{ marginTop: 16 }}>
          {spend.bands.map((b) => (
            <BarRow
              key={b.key}
              label={b.label}
              value={b.members}
              max={bandMax}
              note={share(b.members, members)}
            />
          ))}
        </div>
        <p className="viewMuted" style={{ marginBottom: 0 }}>
          {formatRm(spend.totalCents)} spent in total, averaging {formatRm(spend.averagePerBuyerCents)} per buyer.
          A high top-tenth share means the shop leans on a few regulars.
        </p>
      </section>

      <section className="panel">
        <h2 className="panelTitle">Where they buy</h2>
        <p className="viewMuted" style={{ marginTop: 4 }}>
          A receipt that settles an online order counts as that order, not a separate trip.
        </p>
        <div className="hbarPanel">
          {channelRows.map((r) => (
            <BarRow
              key={r.label}
              label={r.label}
              value={r.value}
              max={channelMax}
              note={share(r.value, members)}
            />
          ))}
        </div>
        {channels.inStoreOnly > 0 ? (
          <p className="viewMuted" style={{ marginBottom: 0 }}>
            {channels.inStoreOnly.toLocaleString()} member{channels.inStoreOnly === 1 ? '' : 's'} buy{channels.inStoreOnly === 1 ? 's' : ''} at the counter but ha{channels.inStoreOnly === 1 ? 's' : 've'} never ordered online.
          </p>
        ) : null}
      </section>

      <section className="panel">
        <h2 className="panelTitle">Who a campaign can reach</h2>
        <section className="statStrip statStrip--3" style={{ marginTop: 12 }}>
          <div>
            <b>{reachability.mailable.toLocaleString()}</b>
            <span>can be emailed ({share(reachability.mailable, members)})</span>
          </div>
          <div>
            <b>{reachability.withEmail.toLocaleString()}</b>
            <span>have an address on file</span>
          </div>
          <div>
            <b>{reachability.consented.toLocaleString()}</b>
            <span>opted in to marketing</span>
          </div>
        </section>
        <table className="dataTable" style={{ marginTop: 16 }}>
          <thead>
            <tr>
              <th>Tier</th>
              <th>Members</th>
              <th>Can be emailed</th>
            </tr>
          </thead>
          <tbody>
            {reachability.byTier.map((t) => (
              <tr key={t.tier}>
                <td>{TIER_LABEL[t.tier] ?? t.tier}</td>
                <td className="gridNumeric">{t.members.toLocaleString()}</td>
                <td className="gridNumeric">
                  {t.mailable.toLocaleString()}
                  <small className="cellSub"> {share(t.mailable, t.members)}</small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="viewMuted" style={{ marginBottom: 0 }}>
          An address without consent cannot be mailed. This is the ceiling on any email campaign.
        </p>
      </section>
    </div>
  );
}
