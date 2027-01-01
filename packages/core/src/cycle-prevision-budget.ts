import { bornesCycle, cycleDe, dansBornes, ecartJours } from './cycle.ts';
import { datesCharge, datesRevenu } from './occurrences.ts';
import { ajouterMois, decomposer, joursDansMois, type Periode } from './periode.ts';
import { recalculerCycle, type EnveloppeCycle, type FluxCycle } from './recalcul-cycle.ts';
import type { ChargeRecurrente, Configuration, RevenuRecurrent, Transaction } from './types.ts';
import { suivreEnveloppes } from './suivi-enveloppes.ts';
import { dotationsProvisions, situationEpargne } from './budget.ts';
import type { PropositionEnveloppe } from './enveloppes-mensuelles.ts';

const actif = (r:{debut?:Periode; fin?:Periode}, p:Periode) => (!r.debut || r.debut<=p) && (!r.fin || p<=r.fin);
const lib = (s:string) => s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim();
const salaire = (s:string) => /\b(salaire|paie)\b/.test(lib(s));
const date = (p:Periode, jour:number) => p+'-'+String(Math.min(jour,joursDansMois(p))).padStart(2,'0');
const depense = (t:Transaction) => t.type === 'depense' || t.type === 'facture';

interface Attendu<T> { element:T; cle:string; date:string|null; }

/** Projection d'un cycle de dépenses : la dernière paie du mois précédent
 * finance le cycle sélectionné, sans compter celle qui ouvre le suivant.
 *
 * En cycles de paie, tout est borné par `bornesCycle` : chaque échéance
 * compte autant de fois qu'elle y tombe. En mois calendaires, la paie est
 * reçue AVANT le mois financé, d'où le rattrapage des charges de fin de mois. */
export function proposerBudgetCycle(config:Configuration, tx:Transaction[], p:Periode, aujourdHui:string, ajustables?:PropositionEnveloppe[]) {
  const avant = ajouterMois(p,-1);
  const paies = config.revenus.filter(r=>actif(r,avant)&&salaire(r.nom));
  const banque = config.comptes.filter(c=>c.type==='courant');
  if (paies.length!==1 || banque.length!==1 || !banque[0]!.soldeDate) return null;
  const paie = paies[0]!;
  const reglage = config.reglageCycle;
  const enPaie = reglage?.mode==='paie';
  if (!enPaie && paie.jour===null) return null;
  const bornes = bornesCycle(p,reglage);
  const dansCycle = (d:string) => dansBornes(d,bornes);
  const debut = enPaie ? bornes.debut : date(avant,paie.jour!);
  const dernierReleve=banque[0]!.soldeDate!;
  const configVariable = ajustables
    ? ajustables.map(l=>({categorieId:l.categorieId,montantPrevu:l.actuel}))
    : config.budgetVariable;
  if (banque[0]!.solde === null || dernierReleve>aujourdHui || p<cycleDe(aujourdHui,reglage)) return null;
  if(configVariable.length===0) return null;
  const operations = tx.filter(t=>t.statut==='validated' && t.compteId===banque[0]!.id);
  const vrais = operations.filter(t=>t.pointage==='pointed' && t.date<=aujourdHui);
  const consommes = new Set<string>();
  const flux:FluxCycle[]=[];
  const salaireId = new Set(config.categories.filter(c=>c.nature==='revenu'&&salaire(c.nom)).map(c=>c.id));
  const proche = (t:Transaction, d:string) => Math.abs(ecartJours(t.date,d))<=4;
  const ajouterRevenu = ({element:r,cle,date:d}:Attendu<RevenuRecurrent>, paieDuCycle:boolean) => {
    const trouves=vrais.filter(t=>t.type==='revenu' && !consommes.has(t.id) &&
      (d===null ? dansCycle(t.date) : proche(t,d)) &&
      (paieDuCycle ? (salaireId.has(t.categorieId??'')||salaire(t.description??'')||salaire(t.commercant??'')) : t.montant===r.montant));
    if(trouves.length>1) return false;
    const t=trouves[0];
    if(t) consommes.add(t.id);
    flux.push({id:cle+':r:'+r.id,type:'entree',centimes:t?.montant??r.montant,
      etat:t?'confirme':d===null||d<aujourdHui?'incertain':'prevu'});
    return true;
  };
  if(!ajouterRevenu({element:paie,cle:avant,date:debut},true)) return null;
  const revenus:Attendu<RevenuRecurrent>[]=config.revenus.filter(r=>!salaire(r.nom)).flatMap((r):Attendu<RevenuRecurrent>[]=>
    r.jour===null ? (actif(r,p)?[{element:r,cle:p,date:null}]:[])
      : datesRevenu(r,config,bornes).map(d=>({element:r,cle:d,date:d})));
  for(const r of revenus) if(!ajouterRevenu(r,false))return null;

  const chargesCibles:Attendu<ChargeRecurrente>[]=config.charges.flatMap((c):Attendu<ChargeRecurrente>[]=>
    c.jour===null ? (actif(c,p)&&!c.moisExclus?.includes(decomposer(p).mois)?[{element:c,cle:p,date:null}]:[])
      : datesCharge(c,bornes).map(d=>({element:c,cle:d,date:d})));
  const chargesFinAvant:Attendu<ChargeRecurrente>[]=enPaie?[]:config.charges.filter(c=>actif(c,avant)&&!c.moisExclus?.includes(decomposer(avant).mois)&&
    c.jour!==null && date(avant,c.jour)>dernierReleve &&
    (date(avant,c.jour)>=debut || (c.fin===avant)) &&
    !chargesCibles.some(n=>n.element.id===c.id)).map(c=>({element:c,cle:avant,date:date(avant,c.jour!)}));
  for(const {element:c,cle,date:d} of [...chargesCibles,...chargesFinAvant]) {
    const trouves=operations.filter(t=>!consommes.has(t.id)&&depense(t)&&t.categorieId===c.categorieId&&
      t.montant===c.montant&&(d===null?dansCycle(t.date):proche(t,d)));
    if(trouves.length>1) return null;
    const t=trouves[0];if(t) consommes.add(t.id);
    flux.push({id:cle+':c:'+c.id,type:'charge',centimes:c.montant,etat:t?'confirme':'prevu'});
  }
  // Inclut les paiements fixes déjà enregistrés qui ne correspondent pas aux échéances récurrentes.
  for(const t of operations.filter(t=>depense(t)&&dansCycle(t.date)&&!consommes.has(t.id))) {
    if(!configVariable.some(c=>c.categorieId===t.categorieId)) {
      // Un écart de montant avec une échéance du même poste nécessite rapprochement.
      if(chargesCibles.some(c=>c.element.categorieId===t.categorieId && (c.date===null||proche(t,c.date))))return null;
      flux.push({id:t.id,type:'charge',centimes:t.montant,etat:'confirme'});
    }
  }
  const provisions=dotationsProvisions(config);
  if (provisions>0) flux.push({id:'provisions:'+p,type:'charge',centimes:provisions,etat:'prevu'});
  const fixes = new Set(chargesCibles.map(c=>c.element.categorieId));
  const suivi = suivreEnveloppes(config,operations,p,aujourdHui);
  const enveloppes:EnveloppeCycle[]=[];
  for(const l of configVariable) {
    if(fixes.has(l.categorieId)) continue;
    const c=config.categories.find(c=>c.id===l.categorieId);
    if(!c||c.nature!=='variable')continue;
    const nom=lib(c.nom);
    const priorite=nom==='courses'?'courses':/^(essence|carburant)\b/.test(nom)?'essence':
      c.criticite==='essentielle'?'essentiel':'facultatif';
    const historique=vrais.filter(t=>depense(t)&&t.categorieId===c.id&&t.date<bornes.debut)
      .sort((a,b)=>b.date.localeCompare(a.date));
    const minimum=priorite==='essence'?historique[0]?.montant:undefined;
    const couts=new Map<string,number>();
    if(priorite==='courses')for(const t of historique) {
      const m=cycleDe(t.date,reglage);
      if(m>=ajouterMois(p,-4) && (couts.size<3 || couts.has(m)))couts.set(m,(couts.get(m)??0)+t.montant);
    }
    const hist=[...couts.values()].sort((a,b)=>a-b);
    const cible=Math.max(l.montantPrevu,minimum??0,hist.length>=2?hist[Math.floor(hist.length/2)]!:0);
    const realise=suivi.categories.find(x=>x.categorieId===c.id)?.depense??0;
    const ancien=ajustables?.find(x=>x.categorieId===c.id)?.dejaDepense??0;
    const aVenir=operations.filter(t=>t.date>aujourdHui&&dansCycle(t.date)&&t.categorieId===c.id&&depense(t))
      .reduce((n,t)=>n+t.montant,0);
    enveloppes.push({id:c.id,priorite,utilise:Math.max(0,realise,ancien,realise+aVenir),cible,minimum});
  }
  if(!enveloppes.some(e=>e.priorite==='courses')||!enveloppes.some(e=>e.priorite==='essence'))return null;
  const plafond=situationEpargne(config,p).plafondManuel;
  const result=recalculerCycle({flux,enveloppes,margeSecurite:config.reglageTresorerie.seuilSecurite,
    objectifEpargne:Math.min(config.reglageEpargne.objectif,plafond??Infinity)});
  return { ...result, chargesProtegees:fixes };
}
