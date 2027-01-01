import { ajouterMois, decomposer, joursDansMois, type Periode } from './periode.ts';
import { recalculerCycle, type EnveloppeCycle, type FluxCycle } from './recalcul-cycle.ts';
import type { Configuration, Transaction } from './types.ts';
import { suivreEnveloppes } from './suivi-enveloppes.ts';
import { dotationsProvisions, situationEpargne } from './budget.ts';
import type { PropositionEnveloppe } from './enveloppes-mensuelles.ts';

const actif = (r:{debut?:Periode; fin?:Periode}, p:Periode) => (!r.debut || r.debut<=p) && (!r.fin || p<=r.fin);
const lib = (s:string) => s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim();
const salaire = (s:string) => /\b(salaire|paie)\b/.test(lib(s));
const date = (p:Periode, jour:number) => p+'-'+String(Math.min(jour,joursDansMois(p))).padStart(2,'0');
const depense = (t:Transaction) => t.type === 'depense' || t.type === 'facture';
const moisDe = (s:string) => s.slice(0,7);

/** Projection du cycle en mois de dépenses : la dernière paie du mois
 * précédent finance le mois sélectionné, sans compter celle du mois cible. */
export function proposerBudgetCycle(config:Configuration, tx:Transaction[], p:Periode, aujourdHui:string, ajustables?:PropositionEnveloppe[]) {
  const avant = ajouterMois(p,-1);
  const paies = config.revenus.filter(r=>actif(r,avant)&&salaire(r.nom));
  const banque = config.comptes.filter(c=>c.type==='courant');
  if (paies.length!==1 || paies[0]!.jour===null || banque.length!==1 || !banque[0]!.soldeDate) return null;
  const paie = paies[0]!;
  const debut = date(avant,paie.jour!);
  const dernierReleve=banque[0]!.soldeDate!;
  const configVariable = ajustables
    ? ajustables.map(l=>({categorieId:l.categorieId,montantPrevu:l.actuel}))
    : config.budgetVariable;
  if (banque[0]!.solde === null || dernierReleve>aujourdHui || p<moisDe(aujourdHui)) return null;
  if(configVariable.length===0) return null;
  const operations = tx.filter(t=>t.statut==='validated' && t.compteId===banque[0]!.id);
  const vrais = operations.filter(t=>t.pointage==='pointed' && t.date<=aujourdHui);
  const consommes = new Set<string>();
  const flux:FluxCycle[]=[];
  const salaireId = new Set(config.categories.filter(c=>c.nature==='revenu'&&salaire(c.nom)).map(c=>c.id));
  const ajouterRevenu = (r:typeof paie, m:Periode, paieDuCycle:boolean) => {
    const trouves=vrais.filter(t=>t.type==='revenu' && moisDe(t.date)===m && !consommes.has(t.id) &&
      (paieDuCycle ? (salaireId.has(t.categorieId??'')||salaire(t.description??'')) : t.montant===r.montant) &&
      (r.jour===null || Math.abs(Number(t.date.slice(8))-r.jour)<=4));
    if(trouves.length>1) return false;
    const t=trouves[0];
    if(t) consommes.add(t.id);
    flux.push({id:m+':r:'+r.id,type:'entree',centimes:t?.montant??r.montant,
      etat:t?'confirme':r.jour===null||date(m,r.jour)<aujourdHui?'incertain':'prevu'});
    return true;
  };
  if(!ajouterRevenu(paie,avant,true)) return null;
  for(const r of config.revenus.filter(r=>actif(r,p)&&!salaire(r.nom))) if(!ajouterRevenu(r,p,false))return null;

  const chargesCibles=config.charges.filter(c=>actif(c,p)&&!c.moisExclus?.includes(decomposer(p).mois));
  const chargesFinAvant=config.charges.filter(c=>actif(c,avant)&&!c.moisExclus?.includes(decomposer(avant).mois)&&
    c.jour!==null && date(avant,c.jour)>dernierReleve &&
    (date(avant,c.jour)>=debut || (c.fin===avant)) &&
    !chargesCibles.some(n=>n.id===c.id));
  for (const [m,charges] of [[p,chargesCibles],[avant,chargesFinAvant]] as const) {
    for(const c of charges) {
      const trouves=operations.filter(t=>!consommes.has(t.id)&&depense(t)&&moisDe(t.date)===m&&t.categorieId===c.categorieId&&
        t.montant===c.montant&&(c.jour===null||Math.abs(Number(t.date.slice(8))-c.jour)<=4));
      if(trouves.length>1) return null;
      const t=trouves[0];if(t) consommes.add(t.id);
      flux.push({id:m+':c:'+c.id,type:'charge',centimes:c.montant,etat:t?'confirme':'prevu'});
    }
  }
  // Inclut les paiements fixes déjà enregistrés qui ne correspondent pas aux échéances récurrentes.
  for(const t of operations.filter(t=>depense(t)&&moisDe(t.date)===p&&!consommes.has(t.id))) {
    if(!configVariable.some(c=>c.categorieId===t.categorieId)) {
      // Un écart de montant avec une échéance du même poste nécessite rapprochement.
      if(chargesCibles.some(c=>c.categorieId===t.categorieId && (c.jour===null||Math.abs(Number(t.date.slice(8))-c.jour)<=4)))return null;
      flux.push({id:t.id,type:'charge',centimes:t.montant,etat:'confirme'});
    }
  }
  const provisions=dotationsProvisions(config);
  if (provisions>0) flux.push({id:'provisions:'+p,type:'charge',centimes:provisions,etat:'prevu'});
  const fixes = new Set(chargesCibles.map(c=>c.categorieId));
  const suivi = suivreEnveloppes(config,operations,p,aujourdHui);
  const enveloppes:EnveloppeCycle[]=[];
  for(const l of configVariable) {
    if(fixes.has(l.categorieId)) continue;
    const c=config.categories.find(c=>c.id===l.categorieId);
    if(!c||c.nature!=='variable')continue;
    const nom=lib(c.nom);
    const priorite=nom==='courses'?'courses':/^(essence|carburant)\b/.test(nom)?'essence':
      c.criticite==='essentielle'?'essentiel':'facultatif';
    const historique=vrais.filter(t=>depense(t)&&t.categorieId===c.id&&moisDe(t.date)<p)
      .sort((a,b)=>b.date.localeCompare(a.date));
    const minimum=priorite==='essence'?historique[0]?.montant:undefined;
    const couts=new Map<string,number>();
    if(priorite==='courses')for(const t of historique) {
      const m=moisDe(t.date);
      if(m>=ajouterMois(p,-4) && (couts.size<3 || couts.has(m)))couts.set(m,(couts.get(m)??0)+t.montant);
    }
    const hist=[...couts.values()].sort((a,b)=>a-b);
    const cible=Math.max(l.montantPrevu,minimum??0,hist.length>=2?hist[Math.floor(hist.length/2)]!:0);
    const realise=suivi.categories.find(x=>x.categorieId===c.id)?.depense??0;
    const ancien=ajustables?.find(x=>x.categorieId===c.id)?.dejaDepense??0;
    const aVenir=operations.filter(t=>t.date>aujourdHui&&moisDe(t.date)===p&&t.categorieId===c.id&&depense(t))
      .reduce((n,t)=>n+t.montant,0);
    enveloppes.push({id:c.id,priorite,utilise:Math.max(0,realise,ancien,realise+aVenir),cible,minimum});
  }
  if(!enveloppes.some(e=>e.priorite==='courses')||!enveloppes.some(e=>e.priorite==='essence'))return null;
  const plafond=situationEpargne(config,p).plafondManuel;
  const result=recalculerCycle({flux,enveloppes,margeSecurite:config.reglageTresorerie.seuilSecurite,
    objectifEpargne:Math.min(config.reglageEpargne.objectif,plafond??Infinity)});
  return { ...result, chargesProtegees:fixes };
}
