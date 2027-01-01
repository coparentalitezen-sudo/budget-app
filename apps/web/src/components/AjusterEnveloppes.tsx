import { useMemo, useState } from 'react';
import { avecEnveloppes, margeMensuelle, proposerEnveloppes } from '@budget/core/src/enveloppes-mensuelles.ts';
import { proposerBudgetCycle } from '@budget/core/src/cycle-prevision-budget.ts';
import { cycleDe } from '@budget/core/src/cycle.ts';
import type { Configuration, LigneBudget, Transaction } from '@budget/core/src/types.ts';
import { enregistrerEnveloppesMensuelles } from '../db/configuration.ts';
import { montant, montantSigne, moisLong } from '../lib/format.ts';
import { Carte, Ligne } from './ui.tsx';

function enCentimes(texte: string): number | null {
  const normalise=texte.trim().replace(',', '.');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(normalise)) return null;
  return Math.round(Number(normalise)*100);
}

export function AjusterEnveloppes({config,transactions,periode,aujourdhui,onEnregistre}:{
  config:Configuration; transactions:Transaction[]; periode:string; aujourdhui:string;
  onEnregistre:(lignes:LigneBudget[])=>void;
}) {
  const [edits,setEdits]=useState<Record<string,string>>({});
  const [propose,setPropose]=useState<ReturnType<typeof proposerBudgetCycle>>(null);
  const [ouvert,setOuvert]=useState(false);
  const [enCours,setEnCours]=useState(false);
  const [message,setMessage]=useState('');
  const [erreur,setErreur]=useState('');
  const plan=useMemo(()=>ouvert ? proposerEnveloppes(config,transactions,periode,aujourdhui) : null,
    [config,transactions,periode,aujourdhui,ouvert]);
  const lignes=plan?.lignes??[];
  const cible = config.reglageTresorerie.seuilSecurite;
  let invalide=false;
  const changements = lignes.flatMap((l)=>{
    if (edits[l.categorieId]===undefined) return [];
    const cents=enCentimes(edits[l.categorieId]!);
    if (cents===null || cents<l.dejaDepense) {invalide=true;return [];}
    return cents===l.actuel ? [] : [{categorieId:l.categorieId,montantPrevu:cents}];
  });
  const marge=ouvert && !invalide
    ? margeMensuelle(avecEnveloppes(config,changements),transactions,periode,aujourdhui):null;
  const courant=periode===cycleDe(aujourdhui,config.reglageCycle);

  const enregistrer=async()=>{
    setErreur('');setMessage('');setEnCours(true);
    try {
      await enregistrerEnveloppesMensuelles(periode,changements);
      onEnregistre(changements);
      setEdits({});setPropose(null);
      setMessage(`Enveloppes enregistrées pour ${moisLong(periode)} uniquement.`);
    } catch (e) {setErreur(e instanceof Error ? e.message : 'L’enregistrement a échoué.');}
    finally{setEnCours(false);}
  };
  return <Carte titre="Ajuster les enveloppes">
    <p className="note">Recalculer part de la paie qui ouvre ce cycle. Il réserve les charges, puis finance en priorité les courses et l’essence. Rien n’est enregistré sans ton accord.</p>
    <div className="filtres">
      <button type="button" className="bascule-item" disabled={enCours} onClick={()=>{
        const editable=plan??proposerEnveloppes(config,transactions,periode,aujourdhui);
        setMessage('');setErreur('');
        try {
          const resultat=proposerBudgetCycle(config,transactions,periode,aujourdhui,editable.lignes);
          if (!resultat || resultat.entrees===0) {
            setErreur('Calcul indisponible : vérifie la paie de référence, le relevé et les échéances. Aucun montant n’a changé.');
            return;
          }
          setEdits(Object.fromEntries(resultat.lignes.map((l)=>[l.id,(l.plafond/100).toFixed(2)])));
          setOuvert(true);setPropose(resultat);
        } catch {
          setErreur('Calcul indisponible. Aucun montant n’a changé.');
        }
      }}>Recalculer</button>
      {!ouvert && <button type="button" className="bascule-item" onClick={()=>setOuvert(true)}>Ajuster à la main</button>}
    </div>
    {erreur && <p role="alert">{erreur}</p>}
    {ouvert && <>
      {propose ? <>
        <Ligne libelle="Reste à vivre prévu après charges" valeur={montantSigne(propose.resteAVivre)} />
        <Ligne libelle="Épargne proposée (sans virement)" valeur={montant(propose.epargneBudgetaire)} />
        <p className="note">C’est une prévision, pas ton solde disponible aujourd’hui. Pour le vérifier, ouvre la trésorerie jour par jour.</p>
        {propose.manqueDejaDepense>0 && <p className="note note-attention">Les dépenses déjà prises en compte dépassent le reste à vivre de {montant(propose.manqueDejaDepense)}.</p>}
      </> : <>
      <Ligne libelle={courant?'Prévision fin de cycle':'Marge sur les revenus du cycle'} valeur={montantSigne(marge)} ton={marge!==null&&marge<cible?'negatif':undefined} />
      <Ligne libelle="Marge à garder" valeur={montant(cible)} />
      {!courant && <p className="note">Estimation pour ce cycle seul, sans supposer de solde de départ. Vérifiez que les dépenses exceptionnelles à venir sont saisies.</p>}
      {marge!==null && marge<cible && <p className="note note-attention">
        Il manque {montant(cible-marge)} pour atteindre la marge, selon les revenus et les charges enregistrés.
      </p>}
      {marge===null && !invalide && <p className="note">Marge indisponible : vérifiez le solde de départ ou les revenus prévus.</p>}
      </>}
      {lignes.length===0 && <p className="note">Aucune enveloppe ajustable ni historique suffisant pour ce cycle.</p>}
      {lignes.map(l=><div className="enveloppe-bloc" key={l.categorieId}>
        <label className="champ-etiquette" htmlFor={`enveloppe-${l.categorieId}`}>{l.nom}</label>
        <p className="note">Prévu : {montant(l.actuel)} · Déjà pris en compte : {montant(l.dejaDepense)}{l.historique!==null?` · Historique (${l.moisObserves} cycles) : ${montant(l.historique)}`:' · Historique insuffisant'}</p>
        <input id={`enveloppe-${l.categorieId}`} className="champ" type="text" inputMode="decimal" disabled={enCours}
          value={edits[l.categorieId]??(l.actuel/100).toFixed(2)} onChange={(e)=>{
            const valeur=e.currentTarget.value;setEdits((old)=>({...old,[l.categorieId]:valeur}));setMessage('');setPropose(null);
          }} />
      </div>)}
      {invalide && <p role="alert" className="note note-attention">Vérifiez les montants : ils ne peuvent pas être inférieurs aux dépenses déjà prises en compte.</p>}
      <div className="filtres">
        <button type="button" className="bascule-item" disabled={enCours||invalide||!changements.length}
          onClick={()=>void enregistrer()}>{enCours?'Enregistrement…':'Enregistrer ce cycle'}</button>
        <button type="button" className="bascule-item" disabled={enCours} onClick={()=>{setEdits({});setPropose(null);setOuvert(false);setErreur('');}}>Fermer sans modifier</button>
      </div>
      {message && <p role="status">{message}</p>}
    </>}
  </Carte>;
}
