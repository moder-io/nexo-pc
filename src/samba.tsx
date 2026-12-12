import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowLeft, ArrowRight, ArrowUp, ChevronRight, Download, File, Folder, FolderPlus, Link, RefreshCw, Upload } from 'lucide-react';
import { address, api, date, errorText, formatBytes, type Profile, type SmbEntry } from './api';
import { Modal } from './dialogs';

const fileNameOrder = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
type EntryKind = 'all' | 'files' | 'folders';
type Visit = { path: string[]; filter: string; kind: EntryKind };
type SortOrder = 'name' | 'modified' | 'size';

export function SambaPanel({ profile, onCheck }: { profile: Profile; onCheck: () => void }) {
  const id = profile.id;
  const [location, setLocation] = useState<{ path: string[]; entries: SmbEntry[] }>();
  const [filter, setFilter] = useState('');
  const [kind, setKind] = useState<EntryKind>('all');
  const [back, setBack] = useState<Visit[]>([]);
  const [forward, setForward] = useState<Visit[]>([]);
  const [sort, setSort] = useState<SortOrder>('name');
  const [folderDialog, setFolderDialog] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [progress, setProgress] = useState<{ label: string; bytes: number }>();
  const pending = useRef(false);

  const read = useCallback(async (path: string[]) => {
    try {
      const entries = await api.sambaList(id, path);
      setLocation({ path, entries });
    } finally {
      if (path.length === 0) onCheck();
    }
  }, [id, onCheck]);

  const run = useCallback(async (operation: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await operation();
    } catch (problem) {
      setError(errorText(problem));
    } finally {
      setProgress(undefined);
      setBusy(false);
      pending.current = false;
    }
  }, []);

  useEffect(() => { void run(() => read([])); }, [read, run]);
  const path = location?.path ?? [];
  const needle = filter.trim().toLocaleLowerCase('es');
  const visible = location?.entries
    .filter(entry => (kind === 'all' || entry.directory === (kind === 'folders'))
      && entry.name.toLocaleLowerCase('es').includes(needle))
    .sort((left, right) => {
      if (left.directory !== right.directory) return left.directory ? -1 : 1;
      const byName = fileNameOrder.compare(left.name, right.name);
      if (sort === 'modified') return right.modified - left.modified || byName;
      if (sort === 'size' && !left.directory) return right.size - left.size || byName;
      return byName;
    }) ?? [];

  const folders = visible.reduce((count, entry) => count + Number(entry.directory), 0);
  const bytes = visible.reduce((total, entry) => total + (entry.directory ? 0 : entry.size), 0);

  function clearFilters() {
    setFilter('');
    setKind('all');
  }

  function browse(target: string[]) {
    void run(async () => {
      await read(target);
      setBack([...back.slice(-49), { path, filter, kind }]);
      setForward([]);
      clearFilters();
    });
  }

  function revisit(direction: 'back' | 'forward') {
    const [from, to, setFrom, setTo] = direction === 'back'
      ? [back, forward, setBack, setForward] as const
      : [forward, back, setForward, setBack] as const;
    const target = from.at(-1);
    if (!target) return;
    void run(async () => {
      await read(target.path);
      setFrom(from.slice(0, -1));
      setTo([...to, { path, filter, kind }]);
      setFilter(target.filter);
      setKind(target.kind);
    });
  }

  function copy(target: string[]) {
    void run(async () => {
      const text = await api.sambaLink(id, target);
      await invoke('plugin:clipboard-manager|write_text', { text });
      setNotice('Enlace SMB copiado.');
    });
  }

  function transfer(entry?: SmbEntry) {
    void run(async () => {
      const label = entry ? 'Descargando ' + entry.name : 'Subiendo archivo';
      const progress = (bytes: number) => setProgress({ label, bytes });
      if (entry) {
        if (await api.sambaDownload(id, [...path, entry.name], progress)) setNotice('Archivo descargado.');
      } else if (await api.sambaUpload(id, path, progress)) {
        setNotice('Archivo subido.');
        await read(path);
      }
    });
  }

  return <>
    <div className="page-heading">
      <div><h1>{profile.name}</h1><p className="mono muted">{address(profile.connection)}</p></div>
      <button className="button" disabled={busy} onClick={() => void run(() => read(path))}>
        <RefreshCw size={17} /> {busy ? 'En curso…' : 'Actualizar'}
      </button>
    </div>
    {error && <p className="notice error" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {progress && <p className="notice" role="status">{progress.label} · {formatBytes(progress.bytes)}</p>}
    {busy && !location && <p className="muted" role="status">Abriendo recurso Samba…</p>}
    {location && <section className="panel detail-panel" aria-label="Explorador Samba">
      <div className="file-toolbar">
        <div className="inline-actions" role="group" aria-label="Navegación de carpetas">
          <button className="icon-button" disabled={busy || !back.length} onClick={() => revisit('back')}
            aria-label="Atrás" title="Atrás"><ArrowLeft size={17} /></button>
          <button className="icon-button" disabled={busy || !forward.length} onClick={() => revisit('forward')}
            aria-label="Adelante" title="Adelante"><ArrowRight size={17} /></button>
          <button className="icon-button" disabled={busy || !path.length} onClick={() => browse(path.slice(0, -1))}
            aria-label="Carpeta superior" title="Carpeta superior"><ArrowUp size={17} /></button>
        </div>
        <ol className="file-path" aria-label="Ruta de la carpeta">
          <li><button className="button" disabled={busy || !path.length} aria-current={path.length === 0 ? 'location' : undefined}
            onClick={() => browse([])}><Folder size={17} />{profile.connection.type === 'samba' && profile.connection.share}</button></li>
          {path.map((part, index) => <li key={index}><ChevronRight size={15} aria-hidden="true" />
            <button className="button" disabled={busy || index === path.length - 1} aria-current={index === path.length - 1 ? 'location' : undefined}
              onClick={() => browse(path.slice(0, index + 1))}>{part}</button>
          </li>)}
        </ol>
        <div className="inline-actions wrap">
          <button className="button" disabled={busy} onClick={() => setFolderDialog(true)}><FolderPlus size={17} /> Nueva carpeta</button>
          <button className="button primary" disabled={busy} onClick={() => transfer()}><Upload size={17} /> Subir archivo</button>
          <button className="icon-button" disabled={busy} onClick={() => copy(path)} aria-label="Copiar enlace de la carpeta" title="Copiar enlace de la carpeta"><Link size={17} /></button>
        </div>
      </div>
      <div className="inline-actions wrap connection-filters">
        <label>Buscar en esta carpeta
          <input type="search" disabled={busy} value={filter} onChange={event => setFilter(event.target.value)} />
        </label>
        <label>Tipo
          <select disabled={busy} value={kind} onChange={event => setKind(event.target.value as EntryKind)}>
            <option value="all">Todos</option>
            <option value="folders">Carpetas</option>
            <option value="files">Archivos</option>
          </select>
        </label>
        <label>Ordenar por
          <select value={sort} onChange={event => setSort(event.target.value as SortOrder)}>
            <option value="name">Nombre</option>
            <option value="modified">Más recientes</option>
            <option value="size">Mayor tamaño</option>
          </select>
        </label>
        <button className="button" disabled={busy || (!filter && kind === 'all')} onClick={clearFilters}>
          Limpiar filtros
        </button>
      </div>
      <div className="muted" role="status">
        Visibles: {visible.length} de {location.entries.length} · Carpetas: {folders} · Archivos: {visible.length - folders} ({formatBytes(bytes)})
      </div>
      {visible.length ? <div className="table-scroll"><table className="smb-table">
        <thead><tr><th scope="col">Nombre</th><th scope="col">Tamaño</th><th scope="col">Modificado</th><th scope="col">Acciones</th></tr></thead>
        <tbody>{visible.map(entry => <tr key={entry.name}>
          <td>{entry.directory ? <button className="file-name" disabled={busy}
            onClick={() => browse([...path, entry.name])}><Folder size={17} />{entry.name}</button> :
            <span className="file-name"><File size={16} aria-hidden="true" />{entry.name}</span>}</td>
          <td>{entry.directory ? '—' : formatBytes(entry.size)}</td>
          <td>{entry.modified > 0 ? date.format(entry.modified * 1000) : '—'}</td>
          <td>
            {!entry.directory && <button className="icon-button" disabled={busy} onClick={() => transfer(entry)} title="Descargar"
              aria-label={'Descargar ' + entry.name}><Download size={17} /></button>}
            <button className="icon-button" disabled={busy} onClick={() => copy([...path, entry.name])} title="Copiar enlace"
              aria-label={'Copiar enlace de ' + entry.name}><Link size={17} /></button>
          </td>
        </tr>)}</tbody>
      </table></div> : <p className="muted">{location.entries.length ? 'Ningún elemento coincide.' : 'La carpeta está vacía.'}</p>}
    </section>}
    {folderDialog && <FolderDialog close={() => setFolderDialog(false)} create={async name => {
      await api.sambaMkdir(id, path, name);
      setFolderDialog(false);
      await run(async () => { setNotice('Carpeta creada.'); await read(path); });
    }} />}
  </>;
}

function FolderDialog({ create, close }: { create: (name: string) => Promise<void>; close: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    setBusy(true);
    setError('');
    try {
      await create(name);
    } catch (problem) {
      setError(errorText(problem));
      setBusy(false);
    }
  }

  return <Modal title="Nueva carpeta" onCancel={close} busy={busy}>
    <form onSubmit={submit}>
      <label>Nombre de carpeta<input name="name" required maxLength={255} disabled={busy} autoFocus /></label>
      {error && <p className="notice error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="button" disabled={busy} onClick={close}>Cancelar</button>
        <button className="button primary" disabled={busy}>{busy ? 'Creando…' : 'Crear carpeta'}</button>
      </div>
    </form>
  </Modal>;
}
