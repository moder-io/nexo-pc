import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { errorText, type Profile, type ProfileInput, type Service } from './api';

function Modal({ title, children, onCancel, busy }: {
  title: string; children: ReactNode; onCancel: () => void; busy: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} aria-labelledby="modal-title" onCancel={event => {
    event.preventDefault();
    if (!busy) onCancel();
  }}>
    <div className="dialog-heading">
      <h2 id="modal-title">{title}</h2>
      <button className="icon-button" aria-label="Cerrar diálogo" onClick={onCancel} disabled={busy}><X size={20} /></button>
    </div>
    {children}
  </dialog>;
}

export function ProfileDialog({ profile, initialType, onSave, onCancel }: {
  profile?: Profile;
  initialType: Service;
  onSave: (input: ProfileInput) => Promise<void>;
  onCancel: () => void;
}) {
  const existing = profile?.connection;
  const ssh = existing?.type === 'ssh' ? existing : undefined;
  const pihole = existing?.type === 'pihole' ? existing : undefined;
  const [type, setType] = useState(initialType);
  const [secret, setSecret] = useState('');
  const [clear, setClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) ?? '').trim();
    const origin = field('origin');
    const port = field('port');
    setError('');
    setBusy(true);
    try {
      await onSave({
        id: profile?.id,
        name: field('name'),
        connection: type === 'ssh' ? { type, host: field('host'), user: field('user') || null, port: port ? Number(port) : null } : { type, origin },
        password: type === 'pihole' && secret ? { action: 'set', value: secret } : { action: clear ? 'clear' : 'keep' },
      });
    } catch (problem) {
      setError(errorText(problem));
      setBusy(false);
    }
  }

  return <Modal title={profile ? 'Editar perfil' : 'Nuevo perfil'} onCancel={onCancel} busy={busy}>
    <form onSubmit={submit} autoComplete="off">
      <fieldset disabled={busy}>
        <label>Nombre del perfil<input name="name" required maxLength={80} defaultValue={profile?.name} placeholder="Servidor de casa" autoFocus /></label>
        {!profile && <label>Tipo de conexión
          <select value={type} onChange={event => setType(event.target.value as Service)}>
            <option value="ssh">SSH</option><option value="pihole">Pi-hole v6</option>
          </select>
        </label>}
        {type === 'ssh' ? <>
          <label>Servidor o alias de OpenSSH<input name="host" required maxLength={253} defaultValue={ssh?.host} placeholder="servidor.local" spellCheck={false} /></label>
          <div className="form-pair">
            <label>Usuario <small>Opcional</small><input name="user" maxLength={128} defaultValue={ssh?.user ?? ''} spellCheck={false} /></label>
            <label>Puerto <small>Opcional</small><input name="port" type="number" min={1} max={65535} defaultValue={ssh?.port ?? ''} /></label>
          </div>
          <p className="muted hint">Si dejas el usuario y el puerto en blanco, OpenSSH usa tu configuración habitual.</p>
        </> : <>
          <label>URL de Pi-hole<input name="origin" type="url" required defaultValue={pihole?.origin} placeholder="https://pi.hole" spellCheck={false} /></label>
          <label>Contraseña <small>Opcional</small>
            <input type="password" autoComplete="new-password" value={secret} onChange={event => setSecret(event.target.value)} maxLength={4096} disabled={clear}
              placeholder={pihole ? 'Dejar en blanco para conservarla' : ''} />
          </label>
          {pihole && <label className="checkbox"><input type="checkbox" checked={clear} disabled={secret.length > 0} onChange={event => setClear(event.target.checked)} /> Quitar la contraseña guardada</label>}
          <p className="muted hint">Si usas 2FA, introduce una contraseña de aplicación. Si cambias la URL, vuelve a introducir la contraseña. Usa HTTP solo en una red de confianza.</p>
        </>}
      </fieldset>
      {error && <p className="notice error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onCancel} disabled={busy}>Cancelar</button>
        <button className="button primary" disabled={busy}>{busy ? 'Guardando…' : 'Guardar perfil'}</button>
      </div>
    </form>
  </Modal>;
}

export function ConfirmDialog({ title, detail, action, confirm, onCancel, danger = false }: {
  title: string; detail: string; action: string; confirm: () => Promise<void>; onCancel: () => void; danger?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await confirm();
    } catch (problem) {
      setError(errorText(problem));
      setBusy(false);
    }
  }
  return <Modal title={title} onCancel={onCancel} busy={busy}>
    <form onSubmit={submit}>
      <p className="muted">{detail}</p>
      {error && <p className="notice error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onCancel} disabled={busy} autoFocus>Cancelar</button>
        <button className={'button ' + (danger ? 'danger' : 'primary')} disabled={busy}>{busy ? 'Aplicando…' : action}</button>
      </div>
    </form>
  </Modal>;
}
