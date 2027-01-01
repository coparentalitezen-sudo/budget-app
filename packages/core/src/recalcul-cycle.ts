export type FluxCycle = {
  id: string;
  type: 'entree' | 'charge';
  centimes: number;
  etat: 'confirme' | 'prevu' | 'incertain';
};

export type EnveloppeCycle = {
  id: string;
  priorite: 'courses' | 'essence' | 'essentiel' | 'facultatif';
  utilise: number;
  cible: number;
  minimum?: number;
};

const ordre = { courses: 0, essence: 1, essentiel: 2, facultatif: 3 } as const;

export function recalculerCycle(options: {
  flux: FluxCycle[];
  enveloppes: EnveloppeCycle[];
  margeSecurite: number;
  objectifEpargne: number;
  // Disponible après financement du cycle, en cash vérifié, hors réserve et enveloppes.
  excedentConfirme?: number;
}) {
  const { flux, enveloppes, margeSecurite, objectifEpargne, excedentConfirme } = options;
  const entier = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (new Set(flux.map(f=>f.id)).size !== flux.length ||
      new Set(enveloppes.map(e=>e.id)).size !== enveloppes.length ||
      !flux.every(f=>entier(f.centimes)) ||
      !enveloppes.every(e=>entier(e.utilise) && entier(e.cible) && entier(e.minimum ?? 0)) ||
      !entier(margeSecurite) || !entier(objectifEpargne) ||
      (excedentConfirme !== undefined && !entier(excedentConfirme))) {
    throw new Error('Données de cycle incomplètes ou en double');
  }

  const entrees = flux.filter(f=>f.type === 'entree' && f.etat !== 'incertain').reduce((s,f)=>s+f.centimes,0);
  // Une charge incertaine peut tout de même tomber : la réserver par prudence.
  const charges = flux.filter(f=>f.type === 'charge').reduce((s,f)=>s+f.centimes,0);
  const resteAVivre = entrees - charges;
  const lignes = enveloppes.map(e=>({...e, plafond:e.utilise}))
    .sort((a,b)=>ordre[a.priorite]-ordre[b.priorite]);
  const depense = lignes.reduce((s,e)=>s+e.utilise,0);
  let marge = Math.max(0,resteAVivre-depense);
  const affecter = (e: typeof lignes[number], limite: number) => {
    const disponible=e.priorite==='facultatif'?Math.max(0,marge-margeSecurite):marge;
    const n=Math.min(disponible,Math.max(0,limite-e.plafond));
    e.plafond+=n;
    marge-=n;
  };

  // D'abord le minimum vital configuré pour chaque catégorie, dans l'ordre choisi.
  for (const e of lignes) if(e.priorite !== 'facultatif') affecter(e,Math.min(e.minimum??0,e.cible));
  // Ensuite remonter les plafonds dans l'ordre. Une dépense déjà réalisée n'est jamais effacée.
  for (const e of lignes) affecter(e,e.cible);

  const besoinEssentielNonFinance = lignes.filter(e=>e.priorite!=='facultatif')
    .reduce((s,e)=>s+Math.max(0,e.cible-e.plafond),0);
  const margeEpargnable=Math.max(0,marge-margeSecurite);
  const epargneBudgetaire = besoinEssentielNonFinance===0 ? Math.min(objectifEpargne,margeEpargnable) : 0;
  const epargneConfirmable = Math.min(epargneBudgetaire,excedentConfirme??0);
  return { entrees, charges, resteAVivre, depense, lignes, marge, manqueDejaDepense:Math.max(0,depense-resteAVivre),
    besoinEssentielNonFinance, epargneBudgetaire, epargneConfirmable };
}
