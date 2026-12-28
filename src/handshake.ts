export function isRecentHandshake(lastHandshake: number, now: number) {
  const age = now - lastHandshake;
  return lastHandshake > 0 && age >= 0 && age <= 180;
}
