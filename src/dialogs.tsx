import { useEffect, useRef, useState, Fragment, type FormEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { errorText, type Profile, type ProfileInput, type Service, type Connection } from './api';

export function Modal({ title, children, onCancel, busy }: {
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
  const samba = existing?.type === 'samba' ? existing : undefined;
  const webConnection = existing?.type === 'pihole' || existing?.type === 'wireguard' ? existing : undefined;
  const [type, setType] = useState(initialType);
  const [certificate, setCertificate] = useState(webConnection?.certificate ?? '');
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
    let connection: Connection;
    if (type === 'ssh') {
      connection = { type, host: field('host'), user: field('user') || null, port: port ? Number(port) : null };
    } else if (type === 'samba') {
      connection = { type, host: field('host'), user: field('user'), domain: field('domain'), port: port ? Number(port) : 445, share: field('share') };
    } else {
      connection = { type, origin, certificate: certificate.trim() || undefined };
    }
    setError('');
    setBusy(true);
    try {
      await onSave({
        id: profile?.id,
        name: field('name'),
        connection,
        password: type !== 'ssh' && secret ? { action: 'set', value: secret } : { action: clear ? 'clear' : 'keep' },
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
          <select value={type} onChange={event => { setType(event.target.value as Service); setSecret(''); setClear(false); setCertificate(''); setError(''); }}>
            <option value="ssh">SSH</option><option value="pihole">Pi-hole v6</option>
            <option value="samba">Samba</option><option value="wireguard">WireGuard</option>
          </select>
        </label>}
        <Fragment key={type}>
        {type === 'ssh' ? <>
          <label>Servidor o alias de OpenSSH<input name="host" required maxLength={253} defaultValue={ssh?.host} placeholder="servidor.local" spellCheck={false} /></label>
          <div className="form-pair">
            <label>Usuario <small>Opcional</small><input name="user" maxLength={128} defaultValue={ssh?.user ?? ''} spellCheck={false} /></label>
            <label>Puerto <small>Opcional</small><input name="port" type="number" min={1} max={65535} defaultValue={ssh?.port ?? ''} /></label>
          </div>
          <p className="muted hint">Si dejas el usuario y el puerto en blanco, OpenSSH usa tu configuración habitual.</p>
        </> : type === 'samba' ? <>
          <div className="form-pair">
            <label>Servidor Samba<input name="host" required maxLength={253} defaultValue={samba?.host} placeholder="nas.local" spellCheck={false} /></label>
            <label>Puerto <small>Opcional</small><input name="port" type="number" min={1} max={65535} defaultValue={samba?.port} placeholder="445" /></label>
          </div>
          <label>Recurso compartido<input name="share" required maxLength={255} defaultValue={samba?.share} placeholder="documentos" /></label>
          <div className="form-pair">
            <label>Usuario<input name="user" required maxLength={120} defaultValue={samba?.user} /></label>
            <label>Dominio <small>Opcional</small><input name="domain" maxLength={120} defaultValue={samba?.domain} placeholder="WORKGROUP" /></label>
          </div>
        </> : <>
          <label>{type === 'pihole' ? 'URL de Pi-hole' : 'URL HTTPS del servicio WireGuard'}
            <input name="origin" type="url" required defaultValue={webConnection?.origin}
              placeholder={type === 'pihole' ? 'https://pi.hole' : 'https://raspberry.local'} spellCheck={false} />
          </label>
          <details open={!!webConnection?.certificate} className="certificate">
            <summary>Certificado HTTPS propio {certificate ? '· Añadido' : '· Opcional'}</summary>
            <p className="muted hint">Carga o pega el certificado público de tu CA o del servidor autofirmado. Solo se usará en este perfil. No incluyas la clave privada.</p>
            <input type="file" aria-label="Cargar certificado PEM" accept=".pem,.crt,.cer" onChange={async event => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              setError('');
              if (file.size > 65536) return setError('El certificado supera los 64 KiB.');
              setBusy(true);
              try {
                const pem = (await file.text()).trim();
                if (!pem.startsWith('-----BEGIN CERTIFICATE-----') || pem.includes('PRIVATE KEY')) {
                  setError('Selecciona un certificado público PEM sin clave privada.');
                } else {
                  setCertificate(pem);
                }
              } catch {
                setError('No se pudo leer el certificado.');
              } finally {
                setBusy(false);
              }
            }} />
            <textarea aria-label="Certificado público PEM" rows={3} spellCheck={false}
              placeholder="-----BEGIN CERTIFICATE-----" value={certificate}
              onChange={event => setCertificate(event.target.value)} />
            {certificate && <button type="button" className="button" onClick={() => {
              setCertificate('');
              setError('');
            }}>Quitar certificado</button>}
          </details>
        </>}
        </Fragment>
        {type !== 'ssh' && <>
          <label>{type === 'wireguard' ? 'Token del servicio' : 'Contraseña'}
            {type !== 'wireguard' && <small>Opcional</small>}
            <input type="password" autoComplete="new-password" value={secret} onChange={event => setSecret(event.target.value)}
              maxLength={type === 'wireguard' ? 128 : type === 'samba' ? 255 : 4096} disabled={clear}
              required={type === 'wireguard' && !profile} placeholder={profile ? 'Dejar en blanco para conservar la credencial' : ''} />
          </label>
          {profile && type !== 'wireguard' && <label className="checkbox"><input type="checkbox" checked={clear}
            disabled={secret.length > 0} onChange={event => setClear(event.target.checked)} /> Quitar la contraseña guardada</label>}
          <p className="muted hint">{type === 'pihole'
            ? 'Si usas 2FA, introduce una contraseña de aplicación. Usa HTTP solo en una red de confianza.'
            : type === 'wireguard' ? 'Usa el token del servicio Nexo WireGuard y un certificado HTTPS de confianza.'
            : 'Samba usa SMB 2 o 3. Introduce el usuario configurado en el recurso compartido.'}
            {profile && ' Si cambias la conexión o su certificado, vuelve a introducir la credencial.'}
          </p>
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
