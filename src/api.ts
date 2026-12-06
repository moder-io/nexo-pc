import { invoke } from '@tauri-apps/api/core';

export type SshConnection = { type: 'ssh'; host: string; user: string | null; port: number | null };
export type PiHoleConnection = { type: 'pihole'; origin: string };
export type Connection = SshConnection | PiHoleConnection;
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
};

export const serviceNames = { ssh: 'SSH', pihole: 'Pi-hole' };
export const number = new Intl.NumberFormat('es-ES');
export const date = new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short' });
export function address(connection: Connection) {
  if (connection.type === 'pihole') return connection.origin;
  const host = connection.port && connection.host.includes(':') ? '[' + connection.host + ']' : connection.host;
  return (connection.user ? connection.user + '@' : '') + host + (connection.port ? ':' + connection.port : '');
}
export function errorText(error: unknown) {
  return typeof error === 'string' ? error : 'La operación no se pudo completar.';
}
