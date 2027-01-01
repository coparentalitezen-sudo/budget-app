import { ajouterJours, bornesCycle, cycleDe, type ReglageCycle } from './cycle.ts';
import { actifSansDate, datesCharge, datesRevenu } from './occurrences.ts';
import { ajouterMois, periodeDe, type DateISO, type Periode } from './periode.ts';
import { contributionCompte } from './rapprochement.ts';
import { somme, type Cents } from './money.ts';
import type { Configuration, Compte, LigneBudget, Transaction } from './types.ts';

const joursEntre=(d:DateISO,e:DateISO)=>Math.abs(Date.parse(d)-Date.parse(e))/86400000;
const nomSimple=(nom:string)=>nom.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const salaire=(nom:string)=>/\b(salaire|paie)\b/.test(nomSimple(nom));
const depense=(t:Transaction)=>t.type==='depense'||t.type==='facture';
/** Cycles budgétaires traversés entre deux dates incluses. */
const cyclesSur=(a:DateISO,b:DateISO,reglage?:ReglageCycle)=>{
  const resultat:Periode[]=[];
  for(let p=cycleDe(a,reglage);p<=cycleDe(b,reglage)&&resultat.length<7;p=ajouterMois(p,1))resultat.push(p);
  return resultat;
};
/**
 * Cycles dont les enveloppes restent à réserver jusqu'à `fin`. En cycles de
 * paie, la borne EST la paie : elle ouvre le cycle suivant, dont les
 * enveloppes ne sont pas à financer avant de l'avoir reçue.
 */
export function cyclesAReserver(aujourdhui:DateISO,fin:DateISO,reglage?:ReglageCycle):Periode[] {
  const derniere=reglage?.mode==='paie'&&fin>aujourdhui?ajouterJours(fin,-1):fin;
  return cyclesSur(aujourdhui,derniere,reglage);
}

export function prochainesPaies(config:Configuration,aujourdhui:DateISO,transactions:Transaction[]=[]): DateISO[] {
  const enPaie=config.reglageCycle?.mode==='paie';
  // Le jour de la paie ouvre déjà le nouveau cycle : la prochaine est la suivante.
  const debut=enPaie?ajouterJours(aujourdhui,1):aujourdhui;
  const fin=bornesCycle(ajouterMois(periodeDe(aujourdhui),4)).fin;
  return [...new Set(config.revenus.filter(r=>salaire(r.nom)).flatMap(r=>datesRevenu(r,config,{debut,fin}))
    .filter(d=>enPaie||!transactions.some(t=>
      t.compteId===config.comptes.find(c=>c.type==='courant')?.id&&t.pointage==='pointed'&&
      t.date<=aujourdhui&&joursEntre(t.date,d)<=4&&ligneSalaire(t,config))))].sort().slice(0,2);
}
interface FluxPrevu {
  cle:string; nom:string; date:DateISO; montant:Cents; categorieId?:string;
  type:'revenu'|'depense'; paie:boolean; dateInconnue:boolean;
}
interface FluxJour {
  nom:string; date:DateISO; montant:Cents; categorieId?:string;
  etat:'rapproche'|'saisi'|'prevu'|'a-verifier'; dateInconnue?:boolean;
  type:Transaction['type'];
}
export interface JourTresorerie {
  date:DateISO;
  solde:Cents;
  pointBas:Cents;
  ordreIncertain:boolean;
  flux:FluxJour[];
}
export interface TresorerieQuotidienne {
  releve:DateISO;
  fin:DateISO;
  soldeReleve:Cents;
  soldeFin:Cents;
  soldeBas:Cents;
  dateBas:DateISO;
  enveloppesReservees:Cents;
  chargesSansDate:Cents;
  detailSansDate: {nom:string;montant:Cents;mois:string}[];
  marge:Cents|null;
  disponiblePrudent:Cents|null;
  fluxPassesAConfirmer:string[];
  enveloppesManquantes:string[];
  jours:JourTresorerie[];
}
const ligneSalaire=(t:Transaction,config:Configuration)=>
  t.type==='revenu'&&salaire([t.description,t.commercant,
    config.categories.find(c=>c.id===t.categorieId)?.nom].filter(Boolean).join(' '));

export function calculerTresorerieQuotidienne(
  config:Configuration, transactions:Transaction[], compte:Compte,
  aujourdhui:DateISO, fin:DateISO, enveloppes:Record<string,LigneBudget[]|undefined>,
):TresorerieQuotidienne|null {
  const releve=compte.soldeDate;
  if(compte.solde===null||!releve||releve>aujourdhui||fin<aujourdhui||joursEntre(fin,releve)>120)return null;
  const reglage=config.reglageCycle;
  const cycleCourant=cycleDe(aujourdhui,reglage);
  const paieBorne=prochainesPaies(config,aujourdhui,transactions).includes(fin);
  const paieSaisieBorne=(t:Transaction)=>t.type==='revenu'&&(
    ligneSalaire(t,config)||config.revenus.some(r=>salaire(r.nom)&&
      datesRevenu(r,config,{debut:fin,fin}).length>0&&r.montant===t.montant));
  const ops=transactions.filter(t=>t.compteId===compte.id||t.compteDestinationId===compte.id);
  const dansCash=(t:Transaction)=>t.date>releve||(t.date===releve&&t.pointage!=='pointed');
  const derniereIncluse=paieBorne&&reglage?.mode==='paie'&&fin>aujourdhui?ajouterJours(fin,-1):fin;
  const esches:FluxPrevu[]=cyclesSur(releve,derniereIncluse,reglage).flatMap(p=>{
    const b=bornesCycle(p,reglage);
    const revenus:FluxPrevu[]=config.revenus.flatMap(r=>datesRevenu(r,config,b).map((date):FluxPrevu=>({
      cle:date+':r:'+r.id,nom:r.nom,date,montant:r.montant,type:'revenu',paie:salaire(r.nom),dateInconnue:false,
    })));
    const depenses:FluxPrevu[]=config.charges.flatMap(c=>{
      const inconnue=c.jour===null;
      const dates=inconnue?(actifSansDate(c,p)?[p===cycleCourant?aujourdhui:b.debut]:[]):datesCharge(c,b);
      return dates.map((date):FluxPrevu=>({
        cle:(inconnue?p:date)+':c:'+c.id,nom:c.nom,date,
        montant:c.montant,categorieId:c.categorieId,type:'depense',paie:false,dateInconnue:inconnue,
      }));
    });
    return [...revenus,...depenses];
  }).filter(e=>e.date<=fin&&!(e.paie&&e.date===fin&&paieBorne));
  const reconciles=new Set<string>();
  const manquants=new Set<string>();
  const prevus:FluxJour[]=[];
  const sansDate:FluxPrevu[]=[];
  for(const e of esches){
    const candidats=ops.filter(t=>{
      if(reconciles.has(t.id)||t.compteId!==compte.id||t.date>fin)return false;
      const dateOK=e.dateInconnue?cycleDe(t.date,reglage)===cycleDe(e.date,reglage):joursEntre(t.date,e.date)<=4;
      if(!dateOK)return false;
      if(e.type==='revenu')return t.type==='revenu'&&(e.paie?ligneSalaire(t,config)||t.montant===e.montant:t.montant===e.montant);
      return depense(t)&&t.montant===e.montant&&
        (t.categorieId===e.categorieId||nomSimple(t.description??'').includes(nomSimple(e.nom)));
    });
    if(candidats.length===1){
      reconciles.add(candidats[0]!.id);
      continue;
    }
    if(e.dateInconnue){
      if(cycleDe(e.date,reglage)>=cycleCourant)sansDate.push(e);
      continue;
    }
    if(e.date<=releve)continue;
    if(e.type==='revenu'&&e.date<aujourdhui){manquants.add(e.nom);continue;}
    prevus.push({
      nom:e.nom,date:e.date<aujourdhui?aujourdhui:e.date,montant:e.type==='revenu'?e.montant:-e.montant,
      categorieId:e.categorieId,etat:e.date<aujourdhui?'a-verifier':'prevu',dateInconnue:e.dateInconnue,type:e.type,
    });
  }
  const fluxSaisis:FluxJour[]=ops.filter(t=>dansCash(t)&&t.date<=fin&&
    !(paieBorne&&t.date===fin&&paieSaisieBorne(t)&&t.pointage!=='pointed')).flatMap(t=>{
    if(t.type==='revenu'&&t.source==='recurring'&&t.pointage!=='pointed'&&t.date<aujourdhui){
      manquants.add(t.description??'Revenu attendu');
      return [];
    }
    return [{nom:t.commercant??t.description??'Opération saisie',
      date:t.source==='recurring'&&t.pointage!=='pointed'&&t.date<aujourdhui?aujourdhui:t.date,
      montant:contributionCompte(t,compte.id),categorieId:t.categorieId??undefined,
      etat:t.pointage==='pointed'?'rapproche':(t.source==='recurring'||t.date>aujourdhui?'prevu':'saisi'),type:t.type}];
  });
  const flux=[...fluxSaisis,...prevus];
  const parJour=new Map<DateISO,FluxJour[]>();
  for(const f of flux)parJour.set(f.date,[...(parJour.get(f.date)??[]),f]);
  for(const date of [aujourdhui,fin])if(!parJour.has(date))parJour.set(date,[]);
  let solde=compte.solde;
  let soldeBas=Infinity, dateBas=aujourdhui;
  const jours:JourTresorerie[]=[];
  for(const [date,fs] of [...parJour.entries()].sort(([a],[b])=>a.localeCompare(b))){
    const moins=somme(fs.filter(f=>f.montant<0).map(f=>f.montant));
    const plus=somme(fs.filter(f=>f.montant>0).map(f=>f.montant));
    const pointBas=solde+moins;
    solde=pointBas+plus;
    if(date<aujourdhui)continue;
    if(pointBas<soldeBas){soldeBas=pointBas;dateBas=date;}
    jours.push({date,solde,pointBas,ordreIncertain:moins<0&&plus>0,flux:fs.sort((a,b)=>a.montant-b.montant)});
  }
  const enveloppesManquantes:string[]=[];
  let enveloppesReservees=0;
  // Les enveloppes ne sont pas inventées comme des débits datés. On réserve
  // au plus leur reste sur les cycles traversés.
  for(const p of cyclesAReserver(aujourdhui,fin,reglage)){
    const lignes=enveloppes[p];
    if(!lignes?.length){enveloppesManquantes.push(p);continue;}
    for(const l of lignes){
      const habituel=ops.filter(t=>t.compteId===compte.id&&t.categorieId===l.categorieId&&
        !dansCash(t)&&cycleDe(t.date,reglage)===p&&t.pointage==='pointed');
      const deja=somme(habituel.map(t=>depense(t)?t.montant:t.type==='remboursement'?-t.montant:0));
      const prevu=somme(flux.filter(f=>f.categorieId===l.categorieId&&cycleDe(f.date,reglage)===p).map(f=>
        f.type==='depense'||f.type==='facture'||f.type==='remboursement'?-f.montant:0));
      const chargeSansDate=somme(sansDate.filter(f=>f.categorieId===l.categorieId&&cycleDe(f.date,reglage)===p).map(f=>f.montant));
      enveloppesReservees+=Math.max(0,l.montantPrevu-Math.max(0,deja+prevu)-chargeSansDate);
    }
  }
  const chargesSansDate=somme(sansDate.map(e=>e.montant));
  const resteAReserver=enveloppesReservees+chargesSansDate;
  const marge=enveloppesManquantes.length?null:solde-resteAReserver;
  return {releve, fin, soldeReleve:compte.solde,soldeFin:solde,soldeBas,dateBas,enveloppesReservees,chargesSansDate,marge,
    detailSansDate:sansDate.map(e=>({nom:e.nom,montant:e.montant,mois:cycleDe(e.date,reglage)})),
    disponiblePrudent:marge===null?null:Math.max(0,Math.min(marge,soldeBas-resteAReserver)),
    fluxPassesAConfirmer:[...manquants],enveloppesManquantes,jours};
}
