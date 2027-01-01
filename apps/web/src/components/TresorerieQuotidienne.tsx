import { useEffect, useState } from 'react';
import { calculerTresorerieQuotidienne, prochainesPaies } from '@budget/core/src/tresorerie-quotidienne.ts';
import { ajouterMois, periodeDe } from '@budget/core/src/periode.ts';
import type { Configuration, LigneBudget, Transaction } from '@budget/core/src/types.ts';
import { lireEnveloppesMensuelles } from '../db/repository.ts';
import { dateCourte, moisLong, montant, montantSigne } from '../lib/format.ts';
import { Carte, Ligne, Valeur } from './ui.tsx';

const moisInclus=(debut:string,fin:string)=>{
  const mois:string[]=[];
  for(let p=periodeDe(debut);p<=periodeDe(fin)&&mois.length<5;p=ajouterMois(p,1))mois.push(p);
  return mois;
};

export function TresorerieQuotidienne({config,transactions,aujourdhui,onActualiser}:{
  config:Configuration; transactions:Transaction[]; aujourdhui:string; onActualiser?:()=>void;
}){
  const [ouvert,setOuvert]=useState(false);
  const [mode,setMode]=useState<'avant'|'apres'>('avant');
  const [lecture,setLecture]=useState<{cle:string;enveloppes:Record<string,LigneBudget[]|undefined>}>();
  const paies=prochainesPaies(config,aujourdhui,transactions);
  const paie=paies[0];
  const fin=mode==='apres'?paies[1]:paie;
  const periode=periodeDe(aujourdhui);
  const compte=config.comptes.find(c=>c.type==='courant');
  const cle=fin?periode+'|'+periodeDe(fin):'';
  const autres=fin?moisInclus(aujourdhui,fin).filter(p=>p!==periode):[];
  const autresCle=autres.join('|');
  useEffect(()=>{
    if(!ouvert||!autresCle)return;
    let active=true;
    void Promise.all(autresCle.split('|').map(async(p)=>
      [p,await lireEnveloppesMensuelles(p).catch(()=>null)] as const)).then(l=>{
      if(active)setLecture({cle,enveloppes:Object.fromEntries(l.map(([p,e])=>[p,e??undefined]))});
    });
    return()=>{active=false;};
  },[ouvert,autresCle,cle]);
  const enveloppes={...(lecture?.cle===cle?lecture.enveloppes:{}),[periode]:config.budgetVariable};
  const vue=ouvert&&fin&&compte?calculerTresorerieQuotidienne(config,transactions,compte,aujourdhui,fin,enveloppes):null;

  return <Carte titre="Trésorerie jour par jour">
    {!ouvert&&<>
      <p className="note">Vois ce que tu peux encore dépenser après tes charges et tes enveloppes, sans attendre la fin du mois.</p>
      <button className="bascule-item" type="button" onClick={()=>setOuvert(true)}>Voir ma trésorerie</button>
    </>}
    {ouvert&&<>
      <div className="filtres">
        <button type="button" className={`bascule-item${mode==='avant'?' actif':''}`} aria-pressed={mode==='avant'}
          onClick={()=>setMode('avant')}>Jusqu’à ma prochaine paie</button>
        {paies.length>=2&&<button type="button" className={`bascule-item${mode==='apres'?' actif':''}`} aria-pressed={mode==='apres'}
          onClick={()=>setMode('apres')}>Avec ma prochaine paie</button>}
      </div>
      {!paie&&<p className="note">Indique le jour de ton salaire dans les revenus récurrents pour obtenir la date de fin.</p>}
      {paie&&!vue&&<p className="note">Actualise le solde de ton compte courant ou importe un relevé récent pour calculer ta trésorerie.</p>}
      {vue&&<>
        <p className="note">Jusqu’au {dateCourte(vue.fin)}, avant la paie de ce jour. Dernier solde vérifié le {dateCourte(vue.releve)} : {montantSigne(vue.soldeReleve)}.</p>
        <span className="solde-libelle">Disponible prudent aujourd’hui</span>
        <Valeur texte={montant(vue.disponiblePrudent)} taille="grande" />
        <p className="note">Ce que tu peux ajouter comme dépense sans entamer les enveloppes prévues ni passer sous zéro avant la date retenue, d’après les mouvements saisis.</p>
        <Ligne libelle="Solde bancaire estimé à la fin de la période" valeur={montantSigne(vue.soldeFin)} />
        <Ligne libelle="Enveloppes restant à réserver" valeur={montant(vue.enveloppesReservees)} />
        {vue.chargesSansDate>0&&<Ligne libelle="Charges sans date à réserver" valeur={montant(vue.chargesSansDate)} />}
        <Ligne libelle="Marge après charges et enveloppes" valeur={montantSigne(vue.marge)} ton={vue.marge!==null&&vue.marge<0?'negatif':undefined} />
        {vue.soldeBas<0&&<p className="note note-attention">
          Point bas possible : {montantSigne(vue.soldeBas)} le {dateCourte(vue.dateBas)}.
        </p>}
        {vue.enveloppesManquantes.length>0&&<p className="note note-attention">
          Marge non calculée : enveloppes indisponibles pour {vue.enveloppesManquantes.map(moisLong).join(', ')}.
        </p>}
        {vue.fluxPassesAConfirmer.length>0&&<p className="note note-attention">
          Revenus attendus non confirmés et non comptés : {vue.fluxPassesAConfirmer.join(', ')}.
        </p>}
        <p className="note">Les enveloppes sont réservées pour chaque mois concerné. Les versements d’épargne et les provisions annuelles non saisis comme opérations ne sont pas déduits ici. Les charges sans date sont réservées par prudence.</p>
        <details>
          <summary className="detail-solde-soustitre">Détail par jour</summary>
          {vue.detailSansDate.length>0&&<div className="enveloppe-bloc">
            <p className="note">Ces dépenses sont réservées sans être placées sur un jour précis :</p>
            {vue.detailSansDate.map((f,i)=><Ligne key={i} libelle={f.nom+' · '+moisLong(f.mois)} valeur={montant(f.montant)} />)}
          </div>}
          {vue.jours.map(j=><div key={j.date} className="enveloppe-bloc">
            <Ligne libelle={dateCourte(j.date)} valeur={montantSigne(j.solde)} ton={j.solde<0?'negatif':undefined}/>
            {j.ordreIncertain&&<p className="note">Encaissement et débit le même jour. Si les débits passent en premier : {montantSigne(j.pointBas)}.</p>}
            {j.flux.map((f,i)=><div key={i} className="transaction-meta">
              {f.nom} · {montantSigne(f.montant)} · {f.dateInconnue?'date inconnue':f.etat==='a-verifier'?'échéance passée à vérifier':f.etat==='saisi'?'saisi, non rapproché':f.etat==='rapproche'?'rapproché':'prévu'}
            </div>)}
          </div>)}
        </details>
      </>}
      <div className="filtres">
        {onActualiser&&<button className="bascule-item" type="button" onClick={onActualiser}>Actualiser mon solde de départ</button>}
        <button className="bascule-item" type="button" onClick={()=>setOuvert(false)}>Masquer la trésorerie</button>
      </div>
    </>}
  </Carte>;
}
