export function isRecentHandshake(lastHandshake: number, now: number) {
  const age = now - lastHandshake;
  return lastHandshake > 0 && age >= 0 && age <= 180;
}

export function handshakeLabel(lastHandshake: number, date: Intl.DateTimeFormat) {
  if (lastHandshake === 0) return 'Sin contacto registrado';
  const instant = new Date(lastHandshake * 1000);
  return Number.isNaN(instant.getTime()) ? 'Fecha de contacto no válida' : 'Último contacto ' + date.format(instant);
}
