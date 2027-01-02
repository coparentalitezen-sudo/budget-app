import type { Cents } from './money.ts';
import type { Transaction } from './types.ts';

/** « 2 736,75 € » -> 273675. `null` si ce n'est pas un montant positif ou nul. */
export function lireMontant(saisie: string): Cents | null {
  const texte = saisie.replace(/[\s€]/g, '').replace(',', '.');
  return /^\d{1,8}(\.\d{1,2})?$/.test(texte) ? Math.round(Number(texte) * 100) : null;
}

/**
 * Correction du montant et de la date d'une opération déjà enregistrée.
 *
 * L'opération garde son identifiant : elle est corrigée sur place, jamais
 * supprimée puis recréée. Une opération générée automatiquement reste donc
 * reconnue et n'est pas régénérée à côté (voir `recurrence.ts`).
 *
 * Une opération POINTÉE est refusée : son montant et sa date viennent du
 * relevé, les changer fausserait le rapprochement bancaire.
 */
export function corrigerOperation(
  t: Transaction,
  saisie: { montant: string; date: string },
): { transaction: Transaction } | { erreur: string } {
  if (t.pointage === 'pointed') {
    return { erreur: 'Opération confirmée par un relevé : dépointez-la avant de la modifier.' };
  }

  const montant = lireMontant(saisie.montant);
  if (montant === null) return { erreur: 'Montant invalide. Exemple : 2736,75' };
  if (montant <= 0) return { erreur: 'Le montant doit être supérieur à zéro.' };

  const jour = new Date(`${saisie.date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(saisie.date) || Number.isNaN(jour.getTime()) ||
      jour.toISOString().slice(0, 10) !== saisie.date) {
    return { erreur: 'Date invalide.' };
  }
  return { transaction: { ...t, montant, date: saisie.date } };
}
