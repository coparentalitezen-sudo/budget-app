import { calculerRealise, type LigneCategorie } from './budget.ts';
import { bornesCycle, dansBornes } from './cycle.ts';
import type { DateISO, Periode } from './periode.ts';
import type { Configuration, Transaction } from './types.ts';

/**
 * Vue des enveloppes réellement consommées. Ne modifie ni le budget prévu
 * ni les transactions. Indépendante des projections de trésorerie.
 */
export function suivreEnveloppes(config: Configuration, transactions: Transaction[], p: Periode, aujourdHui: DateISO) {
  const bornes = bornesCycle(p, config.reglageCycle);
  const operationComptabilisee = (t: Transaction) => t.date <= aujourdHui && (
    t.pointage === 'pointed' || (t.statut === 'validated' && t.source === 'manual')
  );
  const realise = calculerRealise(config, transactions.filter(
    t => dansBornes(t.date, bornes) && operationComptabilisee(t),
  ), p);
  const categories: LigneCategorie[] = config.budgetVariable.map(l => {
    const depense = realise.parCategorie.get(l.categorieId) ?? 0;
    return {
      categorieId: l.categorieId,
      nom: config.categories.find(c => c.id === l.categorieId)?.nom ?? l.categorieId,
      prevu: l.montantPrevu,
      depense,
      restant: l.montantPrevu - depense,
      pourcentage: l.montantPrevu > 0 ? Math.max(0, depense / l.montantPrevu) : 0,
    };
  });
  const prevu = categories.reduce((s, l) => s + l.prevu, 0);
  const utilise = categories.reduce((s, l) => s + l.depense, 0);
  return { categories, prevu, utilise, restant: prevu - utilise, horsEnveloppes: realise.depensesVariables - utilise };
}
