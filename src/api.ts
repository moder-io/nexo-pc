import { Channel, invoke } from '@tauri-apps/api/core';

export type SshConnection = { type: 'ssh'; host: string; user: string | null; port: number | null };
export type PiHoleConnection = { type: 'pihole'; origin: string; certificate?: string };
export type SambaConnection = { type: 'samba'; host: string; port: number; share: string; user: string; domain: string };
export type WireGuardConnection = { type: 'wireguard'; origin: string; certificate?: string };
export type Connection = SshConnection | PiHoleConnection | SambaConnection | WireGuardConnection;
export type Service = Connection['type'];
export type Profile = {
  id: string;
  name: string;
  connection: Connection;
  check: { ok: boolean; time: number; detail: string } | null;
};

export type PasswordChange = { action: 'set'; value: string } | { action: 'keep' | 'clear' };
export type ProfileInput = { id?: string; name: string; connection: Connection; password: PasswordChange };
export type RuleType = 'allow' | 'deny';
export type Rule = { domain: string; type: RuleType; enabled: boolean; readonly: boolean };
export type Snapshot = {
  total: number;
  blocked: number;
  gravity: number | null;
  filtering: { blocking: 'enabled' | 'disabled' | 'failed' | 'unknown'; timer: number | null };
  domains: Rule[];
};
export type Activity = 'allowed' | 'blocked' | 'clients';
export type ActivityRow = { id: string; label: string; count: number };

export type SmbEntry = { name: string; directory: boolean; size: number; modified: number };
export type Peer = {
  publicKey: string; allowedIps: string[]; paused: boolean; lastHandshake: number;
  receivedBytes: number; sentBytes: number; endpoint: string | null; keepaliveSeconds: number | null;
};
export type WireGuardSnapshot = { interface: string; peers: Peer[] };

function transfer(command: 'samba_upload' | 'samba_download', id: string, path: string[], onProgress: (bytes: number) => void) {
  const progress = new Channel<number>(onProgress);
  return invoke<boolean>(command, { id, path, progress });
}

export const api = {
  profiles: () => invoke<Profile[]>('profiles_list'),
  save: (input: ProfileInput) => invoke<Profile>('profile_save', { input }),
  remove: (id: string) => invoke('profile_delete', { id }),
  check: (id: string) => invoke('profile_check', { id }),
  export: () => invoke<boolean>('profiles_export'),
  snapshot: (id: string) => invoke<Snapshot>('pihole_snapshot', { id }),
  activity: (id: string, activity: Activity) => invoke<ActivityRow[]>('pihole_activity', { id, activity }),
  blocking: (id: string, enabled: boolean, minutes?: number) =>
    invoke('pihole_blocking', { id, enabled, minutes }),
  domain: (id: string, ruleType: RuleType, domain: string, remove: boolean) =>
    invoke('pihole_domain', { id, ruleType, domain, remove }),
  sambaList: (id: string, path: string[]) => invoke<SmbEntry[]>('samba_list', { id, path }),
  sambaMkdir: (id: string, path: string[], name: string) => invoke('samba_mkdir', { id, path, name }),
  sambaUpload: (id: string, path: string[], progress: (bytes: number) => void) => transfer('samba_upload', id, path, progress),
  sambaDownload: (id: string, path: string[], progress: (bytes: number) => void) => transfer('samba_download', id, path, progress),
  sambaLink: (id: string, path: string[]) => invoke<string>('samba_link', { id, path }),
  wireGuard: (id: string) => invoke<WireGuardSnapshot>('wireguard_snapshot', { id }),
  wireGuardPause: (id: string, key: string, paused: boolean) => invoke('wireguard_pause', { id, key, paused }),
};

export const serviceNames = { ssh: 'SSH', pihole: 'Pi-hole', samba: 'Samba', wireguard: 'WireGuard' };
export const number = new Intl.NumberFormat('es-ES');
export const date = new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short' });
export function address(connection: Connection) {
  if (connection.type === 'pihole' || connection.type === 'wireguard') return connection.origin;
  if (connection.type === 'samba') {
    const host = connection.host.includes(':') ? '[' + connection.host + ']' : connection.host;
    return 'smb://' + host + (connection.port === 445 ? '' : ':' + connection.port) + '/' + connection.share;
  }
  const host = connection.port && connection.host.includes(':') ? '[' + connection.host + ']' : connection.host;
  return (connection.user ? connection.user + '@' : '') + host + (connection.port ? ':' + connection.port : '');
}
export function errorText(error: unknown) {
  return typeof error === 'string' ? error : 'La operación no se pudo completar.';
}

export function formatBytes(value: number) {
  if (value < 1024) return number.format(value) + ' B';
  const unit = Math.min(4, Math.floor(Math.log(value) / Math.log(1024)));
  return new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 }).format(value / 1024 ** unit)
    + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit];
}
