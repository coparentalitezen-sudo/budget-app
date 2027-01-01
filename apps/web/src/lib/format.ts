import type { BornesCycle } from '@budget/core/src/cycle.ts';
import { formatEUR, type Cents } from '@budget/core/src/money.ts';

/**
 * Formatage d'un montant POSSIBLEMENT inconnu.
 *
 * `formatEUR` n'accepte pas `null` — le typage l'interdit, et `tsc --noEmit`
 * fait échouer le build si on essaie. C'est volontaire : c'est ainsi que
 * deux bugs affichant « 0,00 € » pour des valeurs inconnues ont été trouvés.
 * Pour afficher une valeur incertaine, on passe donc explicitement par ici.
 */
export const INCONNU = 'Inconnu';

export function montant(valeur: Cents | null | undefined): string {
  if (valeur === null || valeur === undefined) return INCONNU;
  return formatEUR(valeur);
}

export function pourcent(valeur: number | null): string {
  if (valeur === null) return INCONNU;
  return `${Math.round(valeur * 100)} %`;
}

export function dateCourte(iso: string): string {
  const [a, m, j] = iso.split('-');
  return `${j}/${m}/${a.slice(2)}`;
}

const NOMS_MOIS = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
];

export function moisLong(periode: string): string {
  const [a, m] = periode.split('-').map(Number);
  return `${NOMS_MOIS[m - 1]} ${a}`;
}

/** "2026-08" -> "Août 2026", pour une pastille de période compacte. */
export function moisPilule(periode: string): string {
  const texte = moisLong(periode);
  return texte.charAt(0).toUpperCase() + texte.slice(1);
}

/** "2026-08" -> "août", sans l'année, pour un intitulé de période court. */
export function nomMois(periode: string): string {
  const [, m] = periode.split('-').map(Number);
  return NOMS_MOIS[m - 1];
}

/** "2026-08-31" -> "31 août", pour un repère de date compact. */
export function jourMois(iso: string): string {
  const [, m, j] = iso.split('-').map(Number);
  return `${j} ${NOMS_MOIS[m - 1]}`;
}

const MOIS_COURTS = [
  'janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.',
];

/** Bornes d'un cycle : "29 déc. → 27 janv.". */
export function libelleBornes({ debut, fin }: BornesCycle): string {
  const court = (iso: string) => {
    const [, m, j] = iso.split('-').map(Number);
    return `${j} ${MOIS_COURTS[m - 1]}`;
  };
  return `${court(debut)} → ${court(fin)}`;
}

/** Comme `montant`, mais préfixe les valeurs positives ou nulles d'un « + ». */
export function montantSigne(valeur: Cents | null | undefined): string {
  if (valeur === null || valeur === undefined) return INCONNU;
  return valeur >= 0 ? `+${formatEUR(valeur)}` : formatEUR(valeur);
}

/**
 * Date du jour à l'heure LOCALE. `toISOString()` donne l'heure UTC : entre
 * minuit et 1 h (2 h l'été), il renvoyait encore la veille — donc l'ancien
 * cycle au début du jour de paie.
 */
export function aujourdhuiISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Montant arrondi à l'euro, sans décimales, pour les étiquettes compactes (calendrier, flux). */
export function montantArrondi(valeur: Cents): string {
  return `${Math.round(valeur / 100).toLocaleString('fr-FR')} €`;
}
