import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { api, dayLabel, people, timeLabel, type Chore, type Person, type Transfer } from './chart';

const instanceKey = ({ date, id }: Chore) => `${date}/${id}`;
const dateLabel = (date: string) => dayLabel(date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

export function TransferDialog({ chores, person, close, refresh }: {
  chores: Chore[]; person: Person; close: () => void; refresh: () => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const recipient = people.find(name => name !== person);
  const chosen = chores.filter(chore => selected.includes(instanceKey(chore)));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/transfers', {
        method: 'POST',
        body: JSON.stringify({ person, reason, chores: chosen.map(({ date, id }) => ({ date, id })) }),
      });
      await refresh();
      close();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not transfer these chores.');
      setBusy(false);
    }
  }

  return <dialog ref={element => { if (element && !element.open) element.showModal(); }}
    onCancel={event => { if (busy) event.preventDefault(); }} onClose={close}
    className="notification-dialog" aria-labelledby="transfer-title">
    <button className="outline icon-button close" aria-label="Close transfer" disabled={busy} onClick={close}><X size={18} /></button>
    <h2 id="transfer-title">Transfer chores</h2>
    <p>Choose your unfinished chores to send to {recipient}. For each one, you’ll take one of {recipient}’s future chores in return.</p>
    <form onSubmit={submit}>
      <fieldset className="transfer-choices" disabled={busy}>
        <legend>Your chores in this view</legend>
        {chores.map(chore => {
          const key = instanceKey(chore);
          return <label key={key}>
            <input type="checkbox" checked={selected.includes(key)} onChange={event => {
              const checked = event.currentTarget.checked;
              setSelected(previous => checked ? [...previous, key] : previous.filter(value => value !== key));
            }} />
            <span>{chore.title}<small>{dateLabel(chore.date)} · {timeLabel(chore.time)}</small></span>
          </label>;
        })}
      </fieldset>
      <label className="transfer-reason">Reason (optional)
        <input value={reason} onChange={event => setReason(event.target.value)} maxLength={120} placeholder="Tired" disabled={busy} />
      </label>
      {error && <p className="notice error" role="alert">{error}</p>}
      <button className="solid" disabled={!chosen.length || busy}>Transfer {chosen.length || ''} {chosen.length === 1 ? 'chore' : 'chores'}</button>
    </form>
  </dialog>;
}

export function TransferHistory({ transfers, person, refresh }: {
  transfers: Transfer[]; person: Person | null; refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function cancel(id: string) {
    setBusy(true);
    setError('');
    try {
      await api(`/transfers/${id}`, { method: 'DELETE', body: JSON.stringify({ person }) });
      await refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not cancel the transfer.');
    } finally {
      setBusy(false);
    }
  }

  return <details className="transfer-history">
    <summary>Transfers &amp; payback balances ({transfers.length})</summary>
    {people.map(to => {
      const remaining = transfers.filter(record => record.to === to && !record.payback);
      if (!remaining.length) return null;
      return <p key={to} className="notice">{to} has {remaining.length} {remaining.length === 1 ? 'chore' : 'chores'} to hand back to {remaining[0].from} when available.</p>;
    })}
    {!transfers.some(record => !record.payback) && <p className="notice">All paybacks are scheduled.</p>}
    {error && <p className="notice error" role="alert">{error}</p>}
    <ul>
      {transfers.map(record => <li key={record.id}>
        <div>
          <strong>{record.chore.title}</strong> · {dateLabel(record.chore.date)}
          <small>{record.from} transferred to {record.to}{record.reason ? ` · ${record.reason}` : ''}</small>
          <small>{record.payback
            ? `Payback to ${record.from}: ${record.payback.title} · ${dateLabel(record.payback.date)}`
            : 'Payback not scheduled yet'}</small>
        </div>
        {person === record.from && record.canCancel && <button className="outline" disabled={busy} onClick={() => void cancel(record.id)}>Cancel transfer</button>}
      </li>)}
    </ul>
  </details>;
}
