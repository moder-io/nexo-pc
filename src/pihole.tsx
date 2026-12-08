import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ListFilter, Plus, RefreshCw, Shield, ShieldOff, Trash2 } from 'lucide-react';
import { api, errorText, number, type Activity, type ActivityRow, type Profile, type Rule, type RuleType, type Snapshot } from './api';
import { ConfirmDialog } from './dialogs';

const activities: [Activity, string][] = [['allowed', 'Dominios permitidos'], ['blocked', 'Dominios bloqueados'], ['clients', 'Clientes']];
const blockingLabels = { enabled: 'Filtrado activo', disabled: 'Filtrado pausado', failed: 'Filtrado con error', unknown: 'Filtrado sin confirmar' };

export function PiHolePanel({ profile, onCheck }: { profile: Profile; onCheck: () => void }) {
  const id = profile.id;
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [activity, setActivity] = useState<Activity>('allowed');
  const [rows, setRows] = useState<ActivityRow[]>();
  const [minutes, setMinutes] = useState(5);
  const [domain, setDomain] = useState('');
  const [ruleType, setRuleType] = useState<RuleType>('deny');
  const [confirm, setConfirm] = useState<'pause' | Rule>();
  const [busy, setBusy] = useState(true);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const current = await api.snapshot(id);
      setSnapshot(current);
    } finally {
      onCheck();
    }
  }, [id, onCheck]);

  const run = useCallback(async (task: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await task();
    } catch (problem) {
      setError(errorText(problem));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => { void run(refresh); }, [refresh, run]);

  async function refreshAfter(message: string) {
    setFeedback(message);
    try {
      await refresh();
    } catch (problem) {
      setSnapshot(undefined);
      setRows(undefined);
      throw problem;
    }
  }

  function mutate(task: () => Promise<unknown>, message: string, done?: () => void) {
    return run(async () => {
      await task();
      done?.();
      await refreshAfter(message);
    });
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void mutate(() => api.domain(id, ruleType, domain, false), 'Regla añadida.', () => setDomain(''));
  }

  function loadActivity(kind: Activity) {
    setActivity(kind);
    setRows(undefined);
    void run(async () => setRows(await api.activity(id, kind)));
  }

  const filtering = snapshot?.filtering;

  return <>
    <div className="page-heading">
      <div><h1>{profile.name}</h1><p className="mono muted">{profile.connection.type === 'pihole' && profile.connection.origin}</p></div>
      <button className="button" disabled={busy} onClick={() => void run(refresh)}><RefreshCw size={17} /> {busy ? 'Actualizando…' : 'Actualizar'}</button>
    </div>
    {error && <p className="notice error" role="alert">{error}</p>}
    {feedback && <p className="notice" role="status">{feedback}</p>}
    {busy && !snapshot && <p className="muted" role="status">Conectando con Pi-hole…</p>}
    {snapshot && filtering && <>
      <section aria-label="Métricas DNS" className="metrics">
        <Metric label="Consultas DNS" value={number.format(snapshot.total)} />
        <Metric label="Bloqueadas" value={number.format(snapshot.blocked)} />
        <Metric label="Tasa de bloqueo" value={snapshot.total ? number.format(Math.round(snapshot.blocked / snapshot.total * 100)) + ' %' : '0 %'} />
        {snapshot.gravity !== null && <Metric label="Dominios en listas" value={number.format(snapshot.gravity)} />}
      </section>
      <section className="panel filtering" aria-label="Filtrado DNS">
        <span className="service-icon">{filtering.blocking === 'disabled' ? <ShieldOff size={23} /> : <Shield size={23} />}</span>
        <div className="grow">
          <h2>{blockingLabels[filtering.blocking]}</h2>
          {filtering.timer !== null && filtering.timer > 0 && <p className="muted">Quedaban {number.format(Math.ceil(filtering.timer))} s en la última consulta.</p>}
        </div>
        {filtering.blocking === 'enabled' && <div className="inline-actions">
          <select aria-label="Duración de la pausa" value={minutes} onChange={event => setMinutes(Number(event.target.value))} disabled={busy}>
            {[5, 15, 30, 60].map(value => <option key={value} value={value}>{value} min</option>)}
          </select>
          <button className="button" disabled={busy} onClick={() => setConfirm('pause')}>Pausar filtrado</button>
        </div>}
        {filtering.blocking !== 'enabled' && <button className="button primary" disabled={busy}
          onClick={() => void mutate(() => api.blocking(id, true), 'Filtrado reanudado.')}>Reanudar filtrado</button>}
      </section>

      <section className="panel detail-panel" aria-labelledby="activity-title">
        <h2 id="activity-title">Actividad DNS</h2>
        <div className="inline-actions wrap">
          <select aria-label="Tipo de actividad DNS" value={activity} onChange={event => loadActivity(event.target.value as Activity)} disabled={busy}>
            {activities.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
          <button className="button" disabled={busy} onClick={() => loadActivity(activity)}><ListFilter size={17} /> Consultar actividad</button>
        </div>
        {rows && (rows.length === 0 ? <p className="muted">Sin resultados para esta consulta.</p> :
          <table><thead><tr><th scope="col">{activity === 'clients' ? 'Cliente' : 'Dominio'}</th><th scope="col">Consultas</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}><td title={row.id}>{row.label}</td><td>{number.format(row.count)}</td></tr>)}</tbody></table>
        )}
      </section>

      <section className="panel detail-panel" aria-labelledby="rules-title">
        <h2 id="rules-title">Reglas de dominio exacto</h2>
        <form className="rule-form" onSubmit={add}>
          <label>Dominio<input placeholder="ejemplo.com" value={domain} onChange={event => setDomain(event.target.value)} required disabled={busy} spellCheck={false} /></label>
          <label>Acción<select value={ruleType} onChange={event => setRuleType(event.target.value as RuleType)} disabled={busy}>
            <option value="deny">Bloquear</option><option value="allow">Permitir</option>
          </select></label>
          <button className="button primary" disabled={busy}><Plus size={17} /> Añadir regla</button>
        </form>
        {snapshot.domains.length === 0 ? <p className="muted">No hay reglas de dominio exacto.</p> :
          <ul className="rules">{snapshot.domains.map(rule =>
            <li key={rule.type + ':' + rule.domain}>
              <span className="mono grow">{rule.domain}</span>
              <span className="muted">{rule.type === 'allow' ? 'Permitido' : 'Bloqueado'}{!rule.enabled && ' · Inactivo'}</span>
              <button className="icon-button" disabled={busy || rule.readonly} aria-label={'Eliminar regla de ' + rule.domain}
                title={rule.readonly ? 'Regla de solo lectura' : 'Eliminar regla'} onClick={() => setConfirm(rule)}><Trash2 size={17} /></button>
            </li>)}
          </ul>}
      </section>
    </>}
    {confirm === 'pause' && <ConfirmDialog title="Pausar el filtrado"
      detail={'Se pausará el filtrado para todos los clientes durante ' + minutes + ' minutos.'}
      action="Pausar filtrado" onCancel={() => setConfirm(undefined)}
      confirm={async () => {
        await api.blocking(id, false, minutes);
        setConfirm(undefined);
        await run(() => refreshAfter('Filtrado pausado.'));
      }} />}
    {confirm && confirm !== 'pause' && <ConfirmDialog title="Eliminar regla"
      detail={'Se eliminará la regla para ' + confirm.domain + '.'} action="Eliminar regla" danger onCancel={() => setConfirm(undefined)}
      confirm={async () => {
        await api.domain(id, confirm.type, confirm.domain, true);
        setConfirm(undefined);
        await run(() => refreshAfter('Regla eliminada.'));
      }} />}
  </>;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="panel metric"><span className="muted">{label}</span><strong>{value}</strong></div>;
}
