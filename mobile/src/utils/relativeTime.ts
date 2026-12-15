/** "il y a 2h" / "2h ago" for a past moment (ISO string or epoch ms). */
export function formatRelative(when: string | number, isFr: boolean): string {
  const then = new Date(when).getTime();
  if (!Number.isFinite(then)) return "";
  const diff = Math.max(0, Date.now() - then);
  const minutes = Math.floor(diff / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const weeks = Math.floor(days / 7);
  const months = Math.floor(days / 30);
  const years = Math.floor(days / 365);

  if (isFr) {
    if (minutes < 1) return "à l'instant";
    if (minutes < 60) return `il y a ${minutes} min`;
    if (hours < 24) return `il y a ${hours}h`;
    if (days < 7) return `il y a ${days} j`;
    if (weeks < 4) return `il y a ${weeks} sem`;
    if (months < 12) return `il y a ${months} mois`;
    return `il y a ${years} an${years > 1 ? "s" : ""}`;
  }
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  if (weeks < 4) return `${weeks}w ago`;
  if (months < 12) return `${months} mo ago`;
  return `${years}y ago`;
}
