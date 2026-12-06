import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowDownToLine, ArrowRight, CircleCheck, CircleX, Clock3, House, Pencil, Plus, Radio, Shield, TerminalSquare, Trash2, X } from 'lucide-react';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/dm-sans';
import { address, api, date, errorText, serviceNames, type Profile, type ProfileInput, type Service } from './api';
import { ConfirmDialog, ProfileDialog } from './dialogs';
import { PiHolePanel } from './pihole';
import type { TerminalStatus } from './terminal';
import logo from './nexo.png';
import './style.css';

const TerminalPane = lazy(() => import('./terminal').then(module => ({ default: module.TerminalPane })));

type Page = 'home' | Service;
type Tab = { id: number; profile: Profile; status: TerminalStatus };
type Dialog = { type: 'edit'; service: Service; profile?: Profile } | { type: 'delete'; profile: Profile };

const pages = [
  { id: 'home', title: 'Inicio', icon: House },
  { id: 'ssh', title: 'SSH', icon: TerminalSquare },
  { id: 'pihole', title: 'Pi-hole', icon: Shield },
] as const;

function App() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [page, setPage] = useState<Page>('home');
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTab, setActiveTab] = useState<number>();
  const [selectedPiHole, setSelectedPiHole] = useState<string>();
  const [sshChoice, setSshChoice] = useState('');
  const [dialog, setDialog] = useState<Dialog>();
  const [checking, setChecking] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [exporting, setExporting] = useState(false);
  const nextTab = useRef(0);
  const listRequest = useRef(0);
  const sshProfiles = profiles.filter(profile => profile.connection.type === 'ssh');
  const piHoleProfiles = profiles.filter(profile => profile.connection.type === 'pihole');
  const piHole = piHoleProfiles.find(profile => profile.id === selectedPiHole) ?? piHoleProfiles[0];
  const sshProfile = sshProfiles.find(profile => profile.id === sshChoice) ?? sshProfiles[0];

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
  const onPiHoleCheck = useCallback(() => { void reload(); }, [reload]);

  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (!ready || storageError || dialog || event.defaultPrevented || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.key.toLowerCase() !== 'n') return;
      if (event.target instanceof HTMLElement && event.target.closest('.terminal-host')) return;
      event.preventDefault();
      setDialog({ type: 'edit', service: page === 'pihole' ? 'pihole' : 'ssh' });
    }
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, [page, dialog, ready, storageError]);

  function open(profile: Profile) {
    if (profile.connection.type === 'pihole') {
      setSelectedPiHole(profile.id);
      setPage('pihole');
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
    if (page === 'pihole') setSelectedPiHole(saved.id);
    if (page === 'ssh') setSshChoice(saved.id);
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
      {storageError && <p className="notice error" role="alert">{storageError}</p>}
      {notice && <p className={'notice ' + (notice.error ? 'error' : '')} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}

      {page === 'home' && ready && <>
        <div className="page-heading home-heading">
          <div><h1>Conexiones</h1><p className="muted">Gestiona tus servidores SSH y el filtrado DNS de tu red.</p></div>
          <div className="inline-actions wrap">
            {profiles.length > 0 && <button className="button" disabled={exporting} onClick={() => void exportProfiles()}><ArrowDownToLine size={17} /> Exportar</button>}
            <button className="button primary" disabled={!!storageError} onClick={() => newProfile('ssh')} aria-keyshortcuts="Control+n"><Plus size={19} /> Nuevo perfil</button>
          </div>
        </div>
        {!storageError && (profiles.length === 0 ?
          <Empty icon={Radio} title="Todavía no hay perfiles" detail="Crea un perfil para abrir un servidor SSH o conectar una instancia de Pi-hole." /> :
          <section aria-label="Perfiles guardados" className="connections">
            {profiles.map(profile =>
              <ConnectionCard key={profile.id} profile={profile} checking={checking.includes(profile.id)}
                onOpen={() => open(profile)} onCheck={() => void check(profile)}
                onEdit={() => setDialog({ type: 'edit', service: profile.connection.type, profile })}
                onDelete={() => setDialog({ type: 'delete', profile })} />)}
          </section>)}
      </>}

      {ready && !storageError && <section hidden={page !== 'ssh'} className="ssh-section" aria-label="Terminales SSH">
        <div className="page-heading">
          <div><h1>Terminal SSH</h1><p className="muted">Abre una sesión con un perfil guardado.</p></div>
          {sshProfile && <div className="inline-actions wrap">
            <select aria-label="Perfil SSH" value={sshProfile.id} onChange={event => setSshChoice(event.target.value)}>
              {sshProfiles.map(profile => <option value={profile.id} key={profile.id}>{profile.name}</option>)}
            </select>
            <button className="button primary" onClick={() => open(sshProfile)}><Plus size={18} /> Nueva sesión</button>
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
          </span><span><kbd>Ctrl</kbd> + <kbd>Mayús</kbd> + <kbd>C</kbd> / <kbd>V</kbd> · Copiar / pegar</span></div>
        </div>}
      </section>}

      {page === 'pihole' && ready && !storageError && (piHole ? <>
        {piHoleProfiles.length > 1 && <div className="profile-picker"><label>Instancia
          <select value={piHole.id} onChange={event => setSelectedPiHole(event.target.value)}>
            {piHoleProfiles.map(profile => <option value={profile.id} key={profile.id}>{profile.name}</option>)}
          </select>
        </label></div>}
        <PiHolePanel key={piHole.id} profile={piHole} onCheck={onPiHoleCheck} />
      </> : <>
        <div className="page-heading"><div><h1>Pi-hole</h1></div></div>
        <Empty icon={Shield} title="No hay instancias de Pi-hole" detail="Crea un perfil de Pi-hole v6 para consultar el filtrado DNS." action={() => newProfile('pihole')} />
      </>)}
    </main>
    {dialog?.type === 'edit' && <ProfileDialog profile={dialog.profile} initialType={dialog.service} onSave={save} onCancel={() => setDialog(undefined)} />}
    {dialog?.type === 'delete' && <ConfirmDialog title="Eliminar perfil" detail={'Se eliminará el perfil «' + dialog.profile.name + '» del equipo.'}
      action="Eliminar perfil" danger onCancel={() => setDialog(undefined)} confirm={async () => {
        await api.remove(dialog.profile.id);
        setDialog(undefined);
        setNotice({ text: 'Perfil eliminado.' });
        await reload();
      }} />}
  </div>;
}

function ConnectionCard({ profile, checking, onOpen, onCheck, onEdit, onDelete }: {
  profile: Profile; checking: boolean; onOpen: () => void; onCheck: () => void; onEdit: () => void; onDelete: () => void;
}) {
  const { check, connection } = profile;
  const Icon = connection.type === 'ssh' ? TerminalSquare : Shield;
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
        title={connection.type === 'ssh' ? 'Comprueba con claves o ssh-agent, sin pedir contraseña' : 'Comprueba que Pi-hole responde'}>{checking ? 'Comprobando…' : 'Comprobar'}</button>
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
