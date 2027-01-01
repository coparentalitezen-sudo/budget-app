import { bornesCycle, dansBornes } from './cycle.ts';
import type { DateISO, Periode } from './periode.ts';
import type { Configuration, Transaction } from './types.ts';

/** Flux du compte courant, pointés sur relevé : aucun montant du prévisionnel. */
export function fluxBudgetPointes(config:Configuration, transactions:Transaction[], mois:Periode, aujourdHui:DateISO) {
  const bornes = bornesCycle(mois, config.reglageCycle);
  const comptes = new Map(config.comptes.map(c=>[c.id,c.type]));
  const categories = new Map(config.categories.map(c=>[c.id,c.nature]));
  const vieCourante = new Map<string,number>();
  let nombre=0, revenus=0, charges=0, provisions=0, depenses=0, versements=0, reprises=0;
  for (const t of transactions) {
    if(t.pointage!=='pointed'||t.date>aujourdHui||!dansBornes(t.date,bornes)) continue;
    const source=comptes.get(t.compteId);
    const destination=t.compteDestinationId?comptes.get(t.compteDestinationId):undefined;
    const nature=t.categorieId?categories.get(t.categorieId):undefined;
    if(source!=='courant'&&destination!=='courant') continue;
    nombre++;
    if(t.type==='reprise_epargne' || (t.type==='transfert'&&source==='epargne'&&destination==='courant')) {
      reprises+=t.montant;continue;
    }
    if(source!=='courant') continue;
    if(t.type==='revenu') revenus+=t.montant;
    else if(t.type==='epargne'||(t.type==='transfert'&&destination!=='courant'&&(destination==='epargne'||nature==='epargne'))) versements+=t.montant;
    else if(t.type==='transfert'&&destination!=='courant'&&(destination==='provisions'||nature==='provision')) provisions+=t.montant;
    else if(t.type==='facture'||t.type==='depense') {
      if(nature==='fixe') charges+=t.montant;
      else if(nature==='provision') provisions+=t.montant;
      else {
        const cle=t.categorieId??'non_categorise';
        depenses+=t.montant;
        vieCourante.set(cle,(vieCourante.get(cle)??0)+t.montant);
      }
    }
  }
  return {nombre,revenus,charges,provisions,depenses,vieCourante,versements,reprises,
    epargneNette:versements-reprises,totalSorties:charges+provisions+depenses+versements};
}
