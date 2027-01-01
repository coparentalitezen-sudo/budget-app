import { bornesCycle, datePaie, datesDuJour, dansBornes, type BornesCycle } from './cycle.ts';
import { ajouterMois, decomposer, periodeDe, type DateISO, type Periode } from './periode.ts';
import { normaliser } from './texte.ts';
import type { ChargeRecurrente, Configuration, RevenuRecurrent } from './types.ts';

/**
 * Dates réelles des opérations récurrentes — source UNIQUE pour le budget
 * prévu, la projection, la trésorerie et la génération automatique.
 */

const actifLe = (e: { debut?: Periode; fin?: Periode }, mois: Periode): boolean =>
  (!e.debut || mois >= e.debut) && (!e.fin || mois <= e.fin);

/** Le salaire est reconnu à son nom : c'est lui qui suit la date de paie calculée. */
export const estSalaire = (r: { nom: string }): boolean => /\b(SALAIRE|PAIE)\b/.test(normaliser(r.nom));

/** Dates d'un revenu entre deux bornes. Vide si son jour n'est pas confirmé (sauf salaire en mode paie). */
export function datesRevenu(r: RevenuRecurrent, config: Configuration, b: BornesCycle): DateISO[] {
  const reglage = config.reglageCycle;
  let dates: DateISO[];
  if (reglage?.mode === 'paie' && estSalaire(r)) {
    // Le jour fixe enregistré (« le 29 ») n'est qu'une approximation de la règle de paie.
    dates = [];
    for (let m = periodeDe(b.debut); m <= periodeDe(b.fin); m = ajouterMois(m, 1)) {
      const d = datePaie(m, reglage);
      if (dansBornes(d, b)) dates.push(d);
    }
  } else {
    dates = r.jour === null ? [] : datesDuJour(r.jour, b);
  }
  return dates.filter((d) => actifLe(r, periodeDe(d)));
}

/** Dates d'une charge entre deux bornes. Vide si son jour n'est pas confirmé. */
export function datesCharge(c: ChargeRecurrente, b: BornesCycle): DateISO[] {
  if (c.jour === null) return [];
  return datesDuJour(c.jour, b).filter(
    (d) => actifLe(c, periodeDe(d)) && !(c.moisExclus ?? []).includes(decomposer(periodeDe(d)).mois),
  );
}

/** Une charge ou un revenu sans date connue compte une fois, pour le mois qui donne son nom au cycle. */
export const actifSansDate = (
  e: { debut?: Periode; fin?: Periode; moisExclus?: number[] },
  p: Periode,
): boolean => actifLe(e, p) && !(e.moisExclus ?? []).includes(decomposer(p).mois);

/** Nombre de fois où un revenu tombe dans le cycle `p`. */
export function nombreRevenu(r: RevenuRecurrent, config: Configuration, p: Periode): number {
  const dateConnue = r.jour !== null || (config.reglageCycle?.mode === 'paie' && estSalaire(r));
  if (!dateConnue) return actifSansDate(r, p) ? 1 : 0;
  return datesRevenu(r, config, bornesCycle(p, config.reglageCycle)).length;
}

/** Nombre de fois où une charge tombe dans le cycle `p` : 0, 1 ou 2. */
export function nombreCharge(c: ChargeRecurrente, config: Configuration, p: Periode): number {
  if (c.jour === null) return actifSansDate(c, p) ? 1 : 0;
  return datesCharge(c, bornesCycle(p, config.reglageCycle)).length;
}
