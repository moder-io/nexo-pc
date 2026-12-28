import { isRecentHandshake } from './handshake';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Network, RefreshCw } from 'lucide-react';
import { address, api, date, errorText, formatBytes, number, type Peer, type Profile, type WireGuardSnapshot } from './api';
import { ConfirmDialog } from './dialogs';

const filters = { all: 'Todos', recent: 'Contacto reciente', paused: 'Pausados' };

export function WireGuardPanel({ profile, onCheck }: { profile: Profile; onCheck: () => void }) {
  const id = profile.id;
  const [reading, setReading] = useState<{ data: WireGuardSnapshot; seconds: number }>();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [limit, setLimit] = useState(20);
  const [selected, setSelected] = useState<Peer>();
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(false);

  const refresh = useCallback(async () => {
    try {
      setReading({ data: await api.wireGuard(id), seconds: Math.floor(Date.now() / 1000) });
    } finally {
      onCheck();
    }
  }, [id, onCheck]);

  const update = useCallback(async (message = '') => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setNotice(message);
    try {
      await refresh();
    } catch (problem) {
      if (message) setReading(undefined);
      setError(errorText(problem));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, [refresh]);

  useEffect(() => { void update(); }, [update]);

  const peers = reading?.data.peers ?? [];
  const recent = (peer: Peer) => !peer.paused && !!reading && isRecentHandshake(peer.lastHandshake, reading.seconds);
  const needle = query.trim().toLocaleLowerCase('es');
  const matches = peers.filter(peer => (filter === 'all' || (filter === 'paused' ? peer.paused : recent(peer))) &&
    (!needle || [peer.publicKey, peer.endpoint ?? '', ...peer.allowedIps].some(field => field.toLocaleLowerCase('es').includes(needle))));
  const counts = [
    ['Clientes', number.format(peers.length)],
    ['Contacto reciente', number.format(peers.filter(recent).length)],
    ['Pausados', number.format(peers.filter(peer => peer.paused).length)],
    ['Recibido', formatBytes(peers.reduce((bytes, peer) => bytes + peer.receivedBytes, 0))],
    ['Enviado', formatBytes(peers.reduce((bytes, peer) => bytes + peer.sentBytes, 0))],
  ];

  return <>
    <div className="page-heading">
      <div><h1>{profile.name}</h1>
        <p className="mono muted">{address(profile.connection)}{reading && ' · ' + reading.data.interface}</p>
      </div>
      <button className="button" disabled={busy} onClick={() => void update()}>
        <RefreshCw size={17} /> {busy ? 'Actualizando…' : 'Actualizar'}
      </button>
    </div>
    {notice && <p className="notice" role="status">{notice}</p>}
    {error && <p className="notice error" role="alert">{error}</p>}
    {busy && !reading && <p className="muted" role="status">Conectando con WireGuard…</p>}
    {reading && <>
      <section className="metrics" aria-label="Estado del túnel">
        {counts.map(([label, value]) => <div className="panel metric" key={label}>
          <span className="muted" title={label === 'Contacto reciente' ? 'Últimos tres minutos' : undefined}>{label}</span><strong>{value}</strong>
        </div>)}
      </section>
      <section className="panel detail-panel" aria-labelledby="peer-title">
        <h2 id="peer-title">Clientes WireGuard</h2>
        {peers.length > 0 && <div className="peer-controls">
          <label>Buscar cliente<input type="search" value={query} placeholder="Red, endpoint o clave pública"
            onChange={event => { setQuery(event.target.value); setLimit(20); }} /></label>
          <label>Estado<select value={filter} onChange={event => { setFilter(event.target.value as keyof typeof filters); setLimit(20); }}>
            {Object.entries(filters).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select></label>
        </div>}
        {matches.length === 0 && <p className="muted">{peers.length ? 'Ningún cliente coincide.' : 'La interfaz no tiene clientes.'}</p>}
        {matches.length > 0 && <ul className="peers">{matches.slice(0, limit).map(peer => <li key={peer.publicKey}>
          <div className="service-icon"><Network size={20} /></div>
          <div className="peer-info grow">
            <h3>{peer.allowedIps.join(', ') || 'Cliente sin redes asignadas'}</h3>
            <p className="mono muted">{peer.publicKey}</p>
            <div className="peer-meta muted">
              {peer.paused && <span>Pausado</span>}
              {recent(peer) && <span>Contacto reciente</span>}
              <span>{peer.lastHandshake > 0 ? 'Último contacto ' + date.format(peer.lastHandshake * 1000) : 'Sin contacto registrado'}</span>
              {peer.endpoint && <span>Endpoint {peer.endpoint}</span>}
              {!!peer.keepaliveSeconds && <span>Keepalive {peer.keepaliveSeconds} s</span>}
              <span>Recibido {formatBytes(peer.receivedBytes)}</span>
              <span>Enviado {formatBytes(peer.sentBytes)}</span>
            </div>
          </div>
          {(peer.paused || peer.allowedIps.length > 0) && <button className="button" disabled={busy}
            onClick={() => setSelected(peer)}>{peer.paused ? 'Reanudar tráfico' : 'Pausar tráfico'}</button>}
        </li>)}</ul>}
        {matches.length > limit && <button className="button list-more" onClick={() => setLimit(value => value + 20)}>Mostrar más</button>}
      </section>
    </>}
    {selected && <ConfirmDialog
      title={selected.paused ? 'Reanudar tráfico' : 'Pausar tráfico'}
      detail={selected.paused ? 'Se restaurarán las redes de este cliente.'
        : 'El servidor retirará temporalmente las redes de este cliente. Si estás usando el mismo túnel, podrías perder el acceso al servidor.'}
      action={selected.paused ? 'Reanudar tráfico' : 'Pausar tráfico'}
      onCancel={() => setSelected(undefined)}
      confirm={async () => {
        await api.wireGuardPause(id, selected.publicKey, !selected.paused);
        setSelected(undefined);
        await update(selected.paused ? 'Tráfico reanudado.' : 'Tráfico pausado.');
      }}
    />}
  </>;
}
