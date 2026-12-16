import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight, Bell, CalendarDays, Check, ChevronLeft, ChevronRight, CircleHelp, CookingPot,
  House, PawPrint, ShoppingBasket, Sparkles, X,
} from 'lucide-react';
import {
  api, dayLabel, localDateTime, people, shift, timeLabel, type Chore, type Completion, type Person, type Week,
} from './chart';
import { useNotifications } from './useNotifications';
import { TransferDialog, TransferHistory } from './Transfers';

const initialDate = new URLSearchParams(window.location.search).get('date') ?? '';
const storedPerson = localStorage.getItem('chore-chart-person');
const icons = { cooking: CookingPot, cleaning: Sparkles, cat: PawPrint, shopping: ShoppingBasket };
const categoryNames = { cooking: 'Cooking', cleaning: 'Cleaning', cat: 'Cat care', shopping: 'Groceries' };
const tone = (person: Person) => person === 'Mufasir' ? 'mufasir' : 'samar';
const choreKey = ({ date, id }: Pick<Chore, 'date' | 'id'>) => `${date}/${id}`;

export function App() {
  const [person, setPerson] = useState<Person | null>(people.find(name => name === storedPerson) ?? null);
  const [view, setView] = useState<'today' | 'week'>(initialDate ? 'week' : 'today');
  const [filter, setFilter] = useState<'all' | 'mine'>('all');
  const [requestedDate, setRequestedDate] = useState(initialDate);
  const [week, setWeek] = useState<Week | null>(null);
  const [todayWeek, setTodayWeek] = useState<Week | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [settings, setSettings] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [takingBack, setTakingBack] = useState(false);
  const notifications = useNotifications(person, todayWeek);

  const load = useCallback(async (date: string, signal?: AbortSignal) => {
    const data = await api<Week>(`/week${date ? '?date=' + encodeURIComponent(date) : ''}`, { signal });
    if (signal?.aborted) return;
    setWeek(data);
    if (data.days.some(day => day.date === data.today)) setTodayWeek(data);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    void load(requestedDate, controller.signal).catch(error => {
      if (!controller.signal.aborted) setLoadError(error.message);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [requestedDate, load]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') void load(requestedDate, controller.signal).catch(() => {});
      if (requestedDate) void api<Week>('/week', { signal: controller.signal }).then(data => {
        if (!controller.signal.aborted) setTodayWeek(data);
      }).catch(() => {});
    };
    const controller = new AbortController();
    if (requestedDate) void api<Week>('/week', { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setTodayWeek(data);
    }).catch(() => {});
    const timer = window.setInterval(refresh, 30_000);
    return () => { window.clearInterval(timer); controller.abort(); };
  }, [requestedDate, load]);

  function selectPerson(next: Person) {
    setPerson(next);
    setActionError('');
    localStorage.setItem('chore-chart-person', next);
  }

  function selectView(next: 'today' | 'week') {
    setView(next);
    if (next === 'today') setRequestedDate('');
  }

  async function toggle(chore: Chore) {
    if (!person) {
      setActionError('Choose Mufasir or Samar under “Who’s here?” before checking off a chore.');
      document.getElementById('person-selector')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    const key = choreKey(chore);
    setActionError('');
    setPending(previous => ({ ...previous, [key]: true }));
    try {
      const { completion } = await api<{ completion: Completion | null }>(`/chores/${key}`, {
        method: 'PUT', body: JSON.stringify({ person, done: !chore.completion }),
      });
      const apply = (current: Week | null) => !current ? current : ({
        ...current, days: current.days.map(day => day.date !== chore.date ? day : ({
          ...day, chores: day.chores.map(item => item.id === chore.id ? { ...item, completion } : item),
        })),
      });
      setWeek(apply);
      setTodayWeek(apply);
      if (chore.assignment) await refreshAfterTransfer();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not update this chore.');
    } finally {
      setPending(previous => ({ ...previous, [key]: false }));
    }
  }

  const today = week?.today ?? localDateTime('Asia/Kolkata').date;
  const todaysChores = (todayWeek ?? week)?.days.find(day => day.date === today)?.chores ?? [];
  const names = filter === 'mine' && person ? [person] : people;
  const showingWeek = view === 'week';
  const scored = showingWeek ? (week?.days.flatMap(day => day.chores) ?? []) : todaysChores;
  const eligible = scored.filter(chore => chore.date >= today && chore.person === person &&
    !chore.completion && !chore.assignment && !pending[choreKey(chore)]);
  const transfers = week?.transfers ?? [];
  const myTransfers = new Map(transfers.filter(record => record.from === person)
    .map(record => [choreKey(record.chore), record]));

  async function takeBack(id: string) {
    setTakingBack(true);
    setActionError('');
    try {
      await api(`/transfers/${id}`, { method: 'DELETE', body: JSON.stringify({ person }) });
      await refreshAfterTransfer();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not take back this chore.');
    } finally {
      setTakingBack(false);
    }
  }

  function renderChore(chore: Chore, compact = false) {
    const key = choreKey(chore);
    const transfer = myTransfers.get(key);
    return <ChoreRow key={key} chore={chore} compact={compact} pending={pending[key]} toggle={toggle}
      takeBack={transfer?.canCancel && !chore.completion ? () => void takeBack(transfer.id) : undefined}
      takeBackDisabled={takingBack || pending[key]}
      takeBackBlocked={chore.completion ? undefined : transfer?.takeBackBlocked} />;
  }

  async function refreshAfterTransfer() {
    setActionError('');
    try {
      await load(requestedDate);
      if (requestedDate) setTodayWeek(await api<Week>('/week'));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not refresh the chore chart.');
    }
  }

  return (
    <div className="layout">
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="Chore Chart home">
          <span className="brand-mark"><PawPrint size={22} /></span>
          <span><strong>Chore Chart</strong><small>OUR LITTLE HOUSEHOLD</small></span>
        </a>
        <div className="side-body">
          <nav aria-label="Chart view">
            <p className="eyebrow side-label">Workspace</p>
            <button className={view === 'today' ? 'nav-button selected' : 'nav-button'} aria-pressed={view === 'today'} onClick={() => selectView('today')}>
              <House size={18} /> Today
            </button>
            <button className={showingWeek ? 'nav-button selected' : 'nav-button'} aria-pressed={showingWeek} onClick={() => selectView('week')}>
              <CalendarDays size={18} /> Week view
            </button>
          </nav>
          <div className="identity" id="person-selector">
            <p className="eyebrow side-label">Who’s here?</p>
            <div className="people" role="group" aria-label="Who’s here?">
              {people.map(name => (
                <button key={name} className={person === name ? 'person selected-person' : 'person'} aria-pressed={person === name} onClick={() => selectPerson(name)}>
                  <span className={`avatar ${tone(name)}`}>{name[0]}</span><span>{name}</span>{person === name && <Check size={15} className="person-check" />}
                </button>
              ))}
            </div>
          </div>
          <button className="nav-button side-reminders" onClick={() => setSettings(true)}><Bell size={18} /> Reminders</button>
        </div>
        <div className="side-footer"><PawPrint size={15} /> Made for two (and a cat).</div>
      </aside>

      <main>
        <header className="topbar">
          <div className="breadcrumb"><span>Household</span><ChevronRight size={14} /><strong>{showingWeek ? 'Week view' : 'Today'}</strong></div>
          <button className="outline reminders-button" onClick={() => setSettings(true)}><Bell size={17} /> Reminders {notifications.active && <span className="online" />}</button>
        </header>

        <div className="content">
          <section className="hero" aria-labelledby="hero-title">
            <div className="hero-copy">
              <p className="hero-date"><CalendarDays size={15} /> {dayLabel(today, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
              <h1 id="hero-title">Only a Cxotul doesn't do the chores.</h1>
              <p>Little things add up to a happy home.</p>
            </div>
            <img src="/house-cat.svg" alt="" width="390" height="230" />
            <span className="hero-index">M &amp; S <span>♡</span></span>
          </section>

          <div className="scoreboard" aria-label={showingWeek ? 'Weekly chore progress' : 'Today’s chore progress'}>
            {people.map(name => {
              const assigned = scored.filter(chore => chore.person === name);
              const done = assigned.filter(chore => chore.completion).length;
              return (
                <div className="score" key={name}>
                  <span className={`avatar score-avatar ${tone(name)}`}>{name[0]}</span>
                  <div className="score-info"><strong>{name}</strong><span>{loading ? 'Loading…' : `${done} of ${assigned.length} assigned chores done`}</span></div>
                  <progress value={done} max={assigned.length || 1} className={tone(name)} aria-label={`${name}’s assigned chores completed`} />
                </div>
              );
            })}
          </div>

          <section className="chart" aria-labelledby="chart-title">
            <div className="chart-head">
              <div><p className="eyebrow">The household chart</p><h2 id="chart-title">{showingWeek ? 'This week at a glance' : 'Today’s chores'}</h2></div>
              <div className="filters" role="group" aria-label="Filter by person">
                <button className={filter === 'all' ? 'active' : ''} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>Everyone</button>
                <button className={filter === 'mine' ? 'active' : ''} aria-pressed={filter === 'mine'} disabled={!person} onClick={() => setFilter('mine')}>My chores</button>
              </div>
            </div>

            {actionError && <p className="notice error" role="alert">{actionError}</p>}
            {!loading && !loadError && <div className="transfer-tools">
              <button className="outline" disabled={!eligible.length} onClick={() => setTransferring(true)}>Transfer chores</button>
              {!person && <small>Pick your name to transfer chores.</small>}
              {person && !eligible.length && <small>No unfinished, unmoved chores of yours in this view.</small>}
            </div>}
            {!notifications.device?.id && notifications.note.startsWith('Reminder:') && <p className="notice" role="status">{notifications.note}</p>}
            {loadError && <div className="notice error" role="alert">{loadError} <button className="text-button" onClick={() => {
              setLoading(true);
              setLoadError('');
              void load(requestedDate).catch(error => setLoadError(error.message)).finally(() => setLoading(false));
            }}>Try again</button></div>}
            {loading && <p className="notice" role="status">Loading the chart…</p>}
            {!showingWeek && !loading && !loadError && (
              <>
                <div className="daily-grid">
                  {names.map(name => <section key={name} className="day-person" aria-label={`${name}’s chores`}>
                    <div className="card-head"><span className={`avatar ${tone(name)}`}>{name[0]}</span><h3>{name}</h3></div>
                    {todaysChores.filter(chore => chore.person === name).map(chore => renderChore(chore))}
                  </section>)}
                </div>
                <button className="text-button week-link" onClick={() => selectView('week')}>See the full week <ArrowRight size={17} /></button>
              </>
            )}
            {showingWeek && week && !loadError && (
              <>
                <div className="week-nav">
                  <button className="outline icon-button" disabled={loading} onClick={() => setRequestedDate(shift(week.start, -7))} aria-label="Previous week"><ChevronLeft size={19} /></button>
                  <strong>{dayLabel(week.start, { day: 'numeric', month: 'short' })} – {dayLabel(shift(week.start, 6), { day: 'numeric', month: 'short', year: 'numeric' })}</strong>
                  <button className="outline icon-button" disabled={loading} onClick={() => setRequestedDate(shift(week.start, 7))} aria-label="Next week"><ChevronRight size={19} /></button>
                  {requestedDate && <button className="text-button" onClick={() => setRequestedDate('')}>Current week</button>}
                </div>
                {!loading && <div className="week-grid" aria-label="Weekly calendar">
                  {week.days.map(day => <section key={day.date} className={day.date === today ? 'week-day current-day' : 'week-day'} aria-label={dayLabel(day.date, { weekday: 'long', month: 'long', day: 'numeric' })}>
                    <div className="week-day-head"><p>{dayLabel(day.date, { weekday: 'short' })}</p><strong>{dayLabel(day.date, { day: 'numeric' })}</strong>{day.date === today && <span>Today</span>}</div>
                    {day.chores.filter(chore => names.includes(chore.person)).map(chore => renderChore(chore, true))}
                  </section>)}
                </div>}
              </>
            )}
            {transfers.length > 0 && <TransferHistory transfers={transfers} person={person} busy={takingBack} takeBack={id => void takeBack(id)} />}
          </section>
          <footer><PawPrint size={14} /> Small acts of care, every day. <span>Times: {week?.timezone.replaceAll('_', ' ') ?? 'Asia/Kolkata'}</span></footer>
        </div>
      </main>

      {settings && <dialog ref={element => { if (element && !element.open) element.showModal(); }} onClose={() => setSettings(false)} className="notification-dialog" aria-labelledby="reminder-title">
        <button className="outline icon-button close" aria-label="Close reminders" onClick={() => setSettings(false)}><X size={18} /></button>
        <span className="dialog-icon"><Bell size={22} /></span>
        <h2 id="reminder-title">A gentle reminder</h2>
        <p>Get a morning summary, reminders when chores are due, and an evening nudge for anything still on the list.</p>
        {notifications.device && <p className="notice">This device: {notifications.device.person} · {notifications.device.id ? 'Background push' : 'While the chart is open'}</p>}
        {!person && <p className="notice"><CircleHelp size={16} /> Pick your name under “Who’s here?” first.</p>}
        <div className="dialog-actions">
          {!notifications.active && <button className="solid" disabled={!person || notifications.busy} onClick={notifications.enable}>Enable notifications</button>}
          {notifications.active && <button className="solid" disabled={notifications.busy} onClick={notifications.test}>Send test notification</button>}
          {notifications.active && !notifications.device?.id && <button className="outline" disabled={notifications.busy} onClick={notifications.enable}>Try background push</button>}
          {notifications.device && <button className="outline" disabled={notifications.busy} onClick={notifications.disable}>Turn off</button>}
        </div>
        {notifications.note && <p className="notice" role="status">{notifications.note}</p>}
        {notifications.error && <p className="notice error" role="alert">{notifications.error}</p>}
      </dialog>}
      {transferring && person && <TransferDialog chores={eligible} person={person} close={() => setTransferring(false)} refresh={refreshAfterTransfer} />}
    </div>
  );
}

function ChoreRow({ chore, pending, toggle, compact = false, takeBack, takeBackDisabled, takeBackBlocked }: {
  chore: Chore; pending: boolean; toggle: (chore: Chore) => void; compact?: boolean;
  takeBack?: () => void; takeBackDisabled: boolean; takeBackBlocked?: string | null;
}) {
  const Icon = icons[chore.category];
  const details = [
    compact ? chore.person : categoryNames[chore.category],
    timeLabel(chore.time),
  ].join(' · ');
  return <div className={`chore-entry${compact ? ' compact' : ''}`}>
    <label className={`chore-row${chore.completion ? ' is-done' : ''}`}>
      {!compact && <span className={`chore-icon ${chore.category}`}><Icon size={18} /></span>}
      <span className="chore-copy">
        <span className="chore-title">{chore.title}</span>
        <small>{details}</small>
        {chore.assignment && <small className="assignment-tag">{chore.assignment.kind === 'transfer'
          ? `From ${chore.assignment.from}` : `Payback to ${chore.person}`}</small>}
        {chore.completion && <small title={new Date(chore.completion.completedAt).toLocaleString()}>Done by {chore.completion.completedBy}</small>}
      </span>
      <span className="check-control">
        <input type="checkbox" aria-label={`${chore.title} for ${chore.person}`} checked={Boolean(chore.completion)} disabled={pending} onChange={() => toggle(chore)} />
        <span className="check-decoration"><Check size={15} strokeWidth={3} /></span>
      </span>
    </label>
    {takeBack && <button className="text-button take-back" disabled={takeBackDisabled} onClick={takeBack} aria-label={`Take back ${chore.title}`}>Take back</button>}
    {takeBackBlocked && <small className="take-back">{takeBackBlocked}</small>}
  </div>;
}
