import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowDownToLine, ArrowRight, CircleCheck, CircleX, Clock3, Folder, House, Network, Pencil, Plus, Radio, Shield, Star, TerminalSquare, Trash2, X } from 'lucide-react';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/dm-sans';
import { address, api, date, errorText, serviceNames, type Profile, type ProfileInput, type Service } from './api';
import { ConfirmDialog, ProfileDialog } from './dialogs';
import { PiHolePanel } from './pihole';
import { SambaPanel } from './samba';
import { WireGuardPanel } from './wireguard';
import type { TerminalStatus } from './terminal';
import logo from './nexo.png';
import './style.css';

const TerminalPane = lazy(() => import('./terminal').then(module => ({ default: module.TerminalPane })));

type CheckFilter = 'all' | 'ok' | 'failed' | 'unchecked';
type Page = 'home' | Service;
type RemoteService = Exclude<Service, 'ssh'>;
type Tab = { id: number; profile: Profile; status: TerminalStatus };
type Dialog = { type: 'edit'; service: Service; profile?: Profile } | { type: 'delete'; profile: Profile };

const pages = [
  { id: 'home', title: 'Inicio', icon: House },
  { id: 'ssh', title: 'SSH', icon: TerminalSquare },
  { id: 'pihole', title: 'Pi-hole', icon: Shield },
  { id: 'samba', title: 'Samba', icon: Folder },
  { id: 'wireguard', title: 'WireGuard', icon: Network },
] as const;

const panels = { pihole: PiHolePanel, samba: SambaPanel, wireguard: WireGuardPanel };
const remotePages = {
  pihole: { icon: Shield, empty: 'No hay instancias de Pi-hole', detail: 'Añade una instancia de Pi-hole v6 para consultar el filtrado DNS.' },
  samba: { icon: Folder, empty: 'No hay recursos Samba', detail: 'Añade un recurso compartido para explorar y transferir archivos.' },
  wireguard: { icon: Network, empty: 'No hay servicios WireGuard', detail: 'Añade el servicio de una Raspberry Pi para consultar y gestionar los clientes del túnel.' },
};
const favoritesKey = 'nexo-pc.favorite-profiles';
const profileNameOrder = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

function loadFavorites(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(favoritesKey) ?? '[]');
    return Array.isArray(saved) && saved.every(id => typeof id === 'string') ? saved : [];
  } catch {
    return [];
  }
}

const serviceIcons = { ssh: TerminalSquare, pihole: Shield, samba: Folder, wireguard: Network };

function App() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [page, setPage] = useState<Page>('home');
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTab, setActiveTab] = useState<number>();
  const [selectedRemote, setSelectedRemote] = useState<Partial<Record<RemoteService, string>>>({});
  const [sshChoice, setSshChoice] = useState('');
  const [query, setQuery] = useState('');
  const [serviceFilter, setServiceFilter] = useState<Service | 'all'>('all');
  const [checkFilter, setCheckFilter] = useState<CheckFilter>('all');
  const [favorites, setFavorites] = useState(loadFavorites);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [dialog, setDialog] = useState<Dialog>();
  const [checking, setChecking] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [exporting, setExporting] = useState(false);
  const nextTab = useRef(0);
  const listRequest = useRef(0);
  const sshProfiles = profiles.filter(profile => profile.connection.type === 'ssh');
  const sshProfile = sshProfiles.find(profile => profile.id === sshChoice) ?? sshProfiles[0];
  const needle = query.trim().toLocaleLowerCase('es');
  const filtersActive = Boolean(needle || serviceFilter !== 'all' || checkFilter !== 'all' || favoritesOnly);
  const visibleProfiles = page === 'home' ? profiles.filter(profile =>
    (checkFilter === 'all' || checkFilter === (profile.check ? profile.check.ok ? 'ok' : 'failed' : 'unchecked')) &&
    (!favoritesOnly || favorites.includes(profile.id)) &&
    (serviceFilter === 'all' || profile.connection.type === serviceFilter) &&
    [profile.name, address(profile.connection)].some(value => value.toLocaleLowerCase('es').includes(needle)),
  ).sort((left, right) =>
    Number(favorites.includes(right.id)) - Number(favorites.includes(left.id)) ||
    profileNameOrder.compare(left.name, right.name),
  ) : [];

  function clearFilters() {
    setQuery('');
    setServiceFilter('all');
    setCheckFilter('all');
    setFavoritesOnly(false);
  }

  function saveFavorites(next: string[]) {
    setFavorites(next);
    try {
      localStorage.setItem(favoritesKey, JSON.stringify(next));
    } catch {
      setNotice({ text: 'No se pudieron guardar los favoritos para la próxima sesión.', error: true });
    }
  }

  function toggleFavorite(id: string) {
    setNotice(undefined);
    saveFavorites(favorites.includes(id) ? favorites.filter(item => item !== id) : [...favorites, id]);
  }

  const reload = useCallback(async () => {
    const request = ++listRequest.current;
    try {
      const current = await api.profiles();
      if (request === listRequest.current) {
        setProfiles(current);
        setStorageError('');
        setReady(true);
      }
    } catch (problem) {
      if (request === listRequest.current) {
        setStorageError(errorText(problem));
        setReady(true);
      }
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);
  const onRemoteCheck = useCallback(() => { void reload(); }, [reload]);

  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (!ready || storageError || dialog || event.defaultPrevented || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.key.toLowerCase() !== 'n') return;
      if (event.target instanceof HTMLElement && event.target.closest('.terminal-host')) return;
      event.preventDefault();
      setDialog({ type: 'edit', service: page === 'home' ? 'ssh' : page });
    }
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, [page, dialog, ready, storageError]);

  function open(profile: Profile) {
    setNotice(undefined);
    const type = profile.connection.type;
    if (type !== 'ssh') {
      setSelectedRemote(current => ({ ...current, [type]: profile.id }));
      setPage(type);
      return;
    }
    const id = ++nextTab.current;
    setTabs(current => [...current, { id, profile, status: 'opening' }]);
    setSshChoice(profile.id);
    setActiveTab(id);
    setPage('ssh');
  }

  function close(id: number) {
    const position = tabs.findIndex(tab => tab.id === id);
    const remaining = tabs.filter(tab => tab.id !== id);
    setTabs(remaining);
    if (activeTab === id) setActiveTab(remaining[Math.min(position, remaining.length - 1)]?.id);
  }

  const updateStatus = useCallback((id: number, status: TerminalStatus) => {
    setTabs(current => current.map(tab => tab.id === id ? { ...tab, status } : tab));
  }, []);

  async function check(profile: Profile) {
    setChecking(current => [...current, profile.id]);
    setNotice(undefined);
    try {
      await api.check(profile.id);
    } catch (problem) {
      setNotice({ text: profile.name + ' · ' + errorText(problem), error: true });
    } finally {
      await reload();
      setChecking(current => current.filter(id => id !== profile.id));
    }
  }

  async function save(input: ProfileInput) {
    const saved = await api.save(input);
    setDialog(undefined);
    if (saved.connection.type === 'ssh') setSshChoice(saved.id);
    else setSelectedRemote(current => ({ ...current, [saved.connection.type]: saved.id }));
    setNotice({ text: 'Perfil guardado.' });
    await reload();
  }

  async function exportProfiles() {
    setExporting(true);
    setNotice(undefined);
    try {
      if (await api.export()) setNotice({ text: 'Perfiles exportados.' });
    } catch (problem) {
      setNotice({ text: errorText(problem), error: true });
    } finally {
      setExporting(false);
    }
  }

  function navigate(next: Page) {
    setNotice(undefined);
    setPage(next);
  }

  const newProfile = (type: Service) => setDialog({ type: 'edit', service: type });
  const active = tabs.find(tab => tab.id === activeTab);
  const reconnectProfile = active?.status === 'closed' && profiles.find(profile => profile.id === active.profile.id);

  function reconnect(profile: Profile) {
    const id = ++nextTab.current;
    setTabs(current => current.map(tab => tab.id === activeTab ? { id, profile, status: 'opening' } : tab));
    setActiveTab(id);
  }

  return <div className="app">
    <a className="skip" href="#contenido">Ir al contenido</a>
    <aside className="sidebar">
      <div className="brand"><img src={logo} alt="" /><span>Nexo <span className="brand-pc">PC</span></span></div>
      <nav aria-label="Navegación principal">
        {pages.map(({ id, title, icon: Icon }) =>
          <button key={id} aria-current={page === id ? 'page' : undefined} onClick={() => navigate(id)}>
            <Icon size={20} /><span>{title}</span>
            {id === 'ssh' && tabs.length > 0 && <span className="nav-count" title="Pestañas de terminal">{tabs.length}</span>}
          </button>)}
      </nav>
    </aside>
    <main id="contenido" tabIndex={-1} className={page === 'ssh' ? 'main ssh-main' : 'main'}>
      <div className="breadcrumb">{pages.find(item => item.id === page)?.title}</div>
      {!ready && <p className="muted" role="status">Cargando perfiles…</p>}
      {storageError && <div className="inline-actions wrap storage-error">
        <p className="notice error" role="alert">{storageError}</p>
        <button className="button" onClick={() => void reload()}>Reintentar carga</button>
      </div>}
      {notice && <p className={'notice ' + (notice.error ? 'error' : '')} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}

      {page === 'home' && ready && <>
        <div className="page-heading home-heading">
          <div><h1>Conexiones</h1><p className="muted">Gestiona tus servidores, archivos compartidos y servicios de red.</p></div>
          <div className="inline-actions wrap">
            {profiles.length > 0 && <button className="button" disabled={exporting || !!storageError} onClick={() => void exportProfiles()}><ArrowDownToLine size={17} /> Exportar</button>}
            <button className="button primary" disabled={!!storageError} onClick={() => newProfile('ssh')} aria-keyshortcuts="Control+n"><Plus size={19} /> Nuevo perfil</button>
          </div>
        </div>
        {!storageError && (profiles.length === 0 ?
          <Empty icon={Radio} title="Todavía no hay perfiles" detail="Crea un perfil para conectar un servidor o un servicio de tu red." /> :
          <>
            <div className="inline-actions wrap connection-filters">
              <label>Buscar perfiles
                <input type="search" value={query} onChange={event => setQuery(event.target.value)} />
              </label>
              <label>Servicio
                <select value={serviceFilter} onChange={event => setServiceFilter(event.target.value as Service | 'all')}>
                  <option value="all">Todos</option>
                  {pages.map(item => item.id !== 'home' && <option key={item.id} value={item.id}>{item.title}</option>)}
                </select>
              </label>
              <label>Última comprobación
                <select value={checkFilter} onChange={event => setCheckFilter(event.target.value as CheckFilter)}>
                  <option value="all">Todos los estados</option>
                  <option value="ok">Correcta</option>
                  <option value="failed">Con errores</option>
                  <option value="unchecked">Sin comprobar</option>
                </select>
              </label>
              <button className="button" aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(current => !current)}>
                <Star size={16} aria-hidden="true" /> Solo favoritos
              </button>
              {filtersActive && <button className="button" onClick={clearFilters}>Limpiar filtros</button>}
            </div>
            {visibleProfiles.length === 0 && <p className="muted" role="status">Ningún perfil coincide con los filtros.</p>}
            <section aria-label="Perfiles guardados" className="connections">
              {visibleProfiles.map(profile =>
                <ConnectionCard key={profile.id} profile={profile} checking={checking.includes(profile.id)}
                  favorite={favorites.includes(profile.id)} onFavorite={() => toggleFavorite(profile.id)}
                  onOpen={() => open(profile)} onCheck={() => void check(profile)}
                  onEdit={() => setDialog({ type: 'edit', service: profile.connection.type, profile })}
                  onDelete={() => setDialog({ type: 'delete', profile })} />)}
            </section>
          </>)}
      </>}

      {ready && (!storageError || tabs.length > 0) && <section hidden={page !== 'ssh'} className="ssh-section" aria-label="Terminales SSH">
        <div className="page-heading">
          <div><h1>Terminal SSH</h1><p className="muted">Abre una sesión con un perfil guardado.</p></div>
          {sshProfile && <div className="inline-actions wrap">
            <select aria-label="Perfil SSH" disabled={!!storageError} value={sshProfile.id} onChange={event => setSshChoice(event.target.value)}>
              {sshProfiles.map(profile => <option value={profile.id} key={profile.id}>{profile.name}</option>)}
            </select>
            <button className="button primary" disabled={!!storageError} onClick={() => open(sshProfile)}><Plus size={18} /> Nueva sesión</button>
          </div>}
        </div>
        {tabs.length === 0 && (sshProfiles.length === 0 ?
          <Empty icon={TerminalSquare} title="No hay perfiles SSH" detail="Añade un alias de OpenSSH o la dirección de un servidor." action={() => newProfile('ssh')} /> :
          <Empty icon={TerminalSquare} title="No hay sesiones abiertas" detail="Elige un perfil y pulsa Nueva sesión." />)}
        {tabs.length > 0 && <div className="terminal-frame">
          <div className="terminal-tabs" aria-label="Sesiones abiertas">
            {tabs.map(tab => <div className={'terminal-tab' + (tab.id === activeTab ? ' selected' : '')} key={tab.id}>
              <button aria-pressed={tab.id === activeTab} onClick={() => setActiveTab(tab.id)}>
                <span className={'dot ' + tab.status} aria-hidden="true" />{tab.profile.name}
              </button>
              <button className="icon-button close-tab" aria-label={'Cerrar sesión de ' + tab.profile.name}
                onClick={() => close(tab.id)}><X size={15} /></button>
            </div>)}
          </div>
          <Suspense fallback={<div className="terminal-pane muted" role="status">Cargando terminal…</div>}>
            {tabs.map(tab => <TerminalPane key={tab.id} tab={tab.id} profile={tab.profile.id}
              active={page === 'ssh' && tab.id === activeTab} onStatus={updateStatus} />)}
          </Suspense>
          <div className="terminal-footer"><span role="status">
            {active?.status === 'closed' ? 'Sesión cerrada' : active?.status === 'opening' ? 'Abriendo OpenSSH…' : active && address(active.profile.connection)}
          </span>{reconnectProfile && <button className="button" disabled={!!storageError} onClick={() => reconnect(reconnectProfile)}>Reconectar</button>}
            <span><kbd>Ctrl</kbd> + <kbd>Mayús</kbd> + <kbd>C</kbd> / <kbd>V</kbd> · Copiar / pegar</span></div>
        </div>}
      </section>}

      {page !== 'home' && page !== 'ssh' && ready && !storageError &&
        <RemotePage service={page} profiles={profiles.filter(profile => profile.connection.type === page)}
          selected={selectedRemote[page]} select={id => setSelectedRemote(current => ({ ...current, [page]: id }))}
          createProfile={() => newProfile(page)} onCheck={onRemoteCheck} />}
    </main>
    {dialog?.type === 'edit' && <ProfileDialog profile={dialog.profile} initialType={dialog.service} onSave={save} onCancel={() => setDialog(undefined)} />}
    {dialog?.type === 'delete' && <ConfirmDialog title="Eliminar perfil" detail={'Se eliminará el perfil «' + dialog.profile.name + '» del equipo.'}
      action="Eliminar perfil" danger onCancel={() => setDialog(undefined)} confirm={async () => {
        await api.remove(dialog.profile.id);
        setDialog(undefined);
        setNotice({ text: 'Perfil eliminado.' });
        if (favorites.includes(dialog.profile.id)) saveFavorites(favorites.filter(id => id !== dialog.profile.id));
        await reload();
      }} />}
  </div>;
}

function RemotePage({ service, profiles, selected, select, createProfile, onCheck }: {
  service: RemoteService; profiles: Profile[]; selected?: string; select: (id: string) => void;
  createProfile: () => void; onCheck: () => void;
}) {
  const profile = profiles.find(current => current.id === selected) ?? profiles[0];
  const Panel = panels[service];
  const info = remotePages[service];
  if (!profile) {
    return <>
      <div className="page-heading"><div><h1>{serviceNames[service]}</h1></div></div>
      <Empty icon={info.icon} title={info.empty} detail={info.detail} action={createProfile} />
    </>;
  }
  return <>
    {profiles.length > 1 && <div className="profile-picker"><label>Perfil de {serviceNames[service]}
      <select value={profile.id} onChange={event => select(event.target.value)}>
        {profiles.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select>
    </label></div>}
    <Panel key={profile.id} profile={profile} onCheck={onCheck} />
  </>;
}

function ConnectionCard({ profile, checking, favorite, onFavorite, onOpen, onCheck, onEdit, onDelete }: {
  profile: Profile; checking: boolean; favorite: boolean; onFavorite: () => void; onOpen: () => void; onCheck: () => void; onEdit: () => void; onDelete: () => void;
}) {
  const { check, connection } = profile;
  const Icon = serviceIcons[connection.type];
  const StatusIcon = check ? (check.ok ? CircleCheck : CircleX) : Clock3;
  const service = serviceNames[connection.type];
  return <article className="panel connection-card">
    <div className="connection-top">
      <div className="service-icon"><Icon size={23} /></div>
      <div className="grow">
        <span className="muted service-name">{service}</span>
        <h2>{profile.name}</h2>
      </div>
      <div className="card-tools">
        <button className="icon-button" aria-pressed={favorite} title="Favorito"
          aria-label={'Favorito: ' + profile.name} onClick={onFavorite}>
          <Star size={17} fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" />
        </button>
        <button className="icon-button" disabled={checking} title="Editar perfil" aria-label={'Editar ' + profile.name} onClick={onEdit}><Pencil size={17} /></button>
        <button className="icon-button" disabled={checking} title="Eliminar perfil" aria-label={'Eliminar ' + profile.name} onClick={onDelete}><Trash2 size={17} /></button>
      </div>
    </div>
    <p className="mono connection-address">{address(connection)}</p>
    <div className={'check ' + (check?.ok ? 'success' : check ? 'failure' : '')} title={check?.detail}>
      <StatusIcon size={16} aria-hidden="true" />
      <span>{check ? (check.ok ? 'Comprobación correcta' : 'Falló la comprobación') : 'Sin comprobar'}</span>
      {check && <time dateTime={new Date(check.time).toISOString()}>{date.format(check.time)}</time>}
    </div>
    <div className="card-actions">
      <button className="button" disabled={checking} onClick={onCheck}
        title={connection.type === 'ssh' ? 'Comprueba con claves o ssh-agent, sin pedir contraseña' : 'Comprueba la conexión al servicio'}>{checking ? 'Comprobando…' : 'Comprobar'}</button>
      <button className="button open-button" onClick={onOpen}>Abrir {service} <ArrowRight size={17} /></button>
    </div>
  </article>;
}

function Empty({ icon: Icon, title, detail, action }: { icon: typeof Radio; title: string; detail: string; action?: () => void }) {
  return <section className="empty panel">
    <div className="service-icon"><Icon size={25} /></div>
    <h2>{title}</h2>
    <p className="muted">{detail}</p>
    {action && <button className="button primary" onClick={action}><Plus size={18} /> Nuevo perfil</button>}
  </section>;
}

createRoot(document.getElementById('root')!).render(<App />);
