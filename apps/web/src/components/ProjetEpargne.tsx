import { useState } from 'react';
import { lireMontant } from '@budget/core/src/correction.ts';
import { cibleFondUrgence } from '@budget/core/src/fondUrgence.ts';
import { planifierProjet, versementPourDate } from '@budget/core/src/projets.ts';
import type { Configuration, ObjectifEpargne } from '@budget/core/src/types.ts';
import {
  enregistrerCibleUrgence, enregistrerProjet, mouvementProjet, supprimerProjet,
} from '../db/configuration.ts';
import { dateCourte, montant, pourcent } from '../lib/format.ts';
import { Carte } from './ui.tsx';

const enTexte = (c: number | null) => (c === null ? '' : (c / 100).toFixed(2).replace('.', ',').replace(',00', ''));
/** Un versement du cycle en cours est encore à faire : sa date de paie est passée. */
const quand = (date: string, aujourdhui: string) => (date <= aujourdhui ? 'dès ce cycle' : `vers le ${dateCourte(date)}`);
const messageDe = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Création ou modification d'un projet, avec la date d'arrivée estimée en direct. */
export function FormulaireProjet({
  config, periode, aujourdhui, objectif, onFerme,
}: {
  config: Configuration;
  periode: string;
  aujourdhui: string;
  objectif?: ObjectifEpargne;
  onFerme: () => void;
}) {
  const urgence = objectif?.type === 'urgence';
  const reglage = config.reglageFondUrgence;
  const [nom, setNom] = useState(objectif?.nom ?? '');
  const [modeUrgence, setModeUrgence] = useState<'montant' | 'mois'>(reglage.mode === 'manuel' ? 'montant' : 'mois');
  const [mois, setMois] = useState(reglage.mode === 'manuel' ? 3 : reglage.nombreDeMois);
  const [cible, setCible] = useState(
    enTexte(urgence ? (reglage.mode === 'manuel' ? reglage.montant : null) : objectif?.objectifTotal ?? null),
  );
  const [epargne, setEpargne] = useState(objectif ? enTexte(objectif.montantActuel) : '0');
  const [versement, setVersement] = useState(enTexte(objectif?.versementMensuelCible ?? null));
  const [date, setDate] = useState('');
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, setEnCours] = useState(false);

  const cibleCalculee = urgence && modeUrgence === 'mois'
    ? cibleFondUrgence(config, periode, {
        ...(reglage.mode === 'depenses_essentielles' ? reglage : {}), mode: 'depenses_essentielles', nombreDeMois: mois,
      }).cible
    : lireMontant(cible);
  const dejaEpargne = epargne.trim() === '' ? null : lireMontant(epargne);
  const mensuel = lireMontant(versement);

  const brouillon: ObjectifEpargne = {
    id: objectif?.id ?? 'nouveau', nom, type: objectif?.type ?? 'autre', objectifTotal: cibleCalculee,
    montantActuel: dejaEpargne, versementMensuelCible: mensuel ?? 0, priorite: 1,
  };
  const plan = cibleCalculee && dejaEpargne !== null && mensuel !== null
    ? planifierProjet(config, brouillon, periode)
    : null;

  const calculer = (jour: string) => {
    setDate(jour);
    setErreur(null);
    if (!jour) return;
    if (!cibleCalculee) { setErreur('Indiquez d’abord la somme à atteindre.'); return; }
    const v = versementPourDate(config, { ...brouillon, montantActuel: dejaEpargne ?? 0 }, aujourdhui, jour);
    if (v === null) setErreur('Impossible d’être prêt à cette date. Choisissez-en une plus lointaine.');
    else setVersement(enTexte(v));
  };

  const enregistrer = async () => {
    if (!nom.trim()) { setErreur('Donnez un nom au projet.'); return; }
    if (!cibleCalculee) { setErreur('Indiquez la somme à atteindre. Exemple : 1500'); return; }
    if (epargne.trim() !== '' && dejaEpargne === null) { setErreur('« Déjà épargné » n’est pas un montant valide.'); return; }
    if (mensuel === null) { setErreur('Indiquez la somme à mettre de côté chaque mois. Exemple : 100'); return; }
    setEnCours(true);
    setErreur(null);
    try {
      if (urgence) await enregistrerCibleUrgence(modeUrgence === 'mois' ? { mois } : { montant: cibleCalculee });
      await enregistrerProjet({
        id: objectif?.id,
        nom: nom.trim(),
        type: objectif?.type ?? 'autre',
        objectifTotal: cibleCalculee,
        montantActuel: dejaEpargne,
        versementMensuel: mensuel,
        priorite: objectif?.priorite ?? Math.max(0, ...config.objectifsEpargne.map((o) => o.priorite)) + 1,
      });
      onFerme();
    } catch (e) {
      setErreur(messageDe(e));
      setEnCours(false);
    }
  };

  return (
    <Carte titre={objectif ? `Modifier « ${objectif.nom} »` : 'Nouveau projet'}>
      <form className="modifier-operation" onSubmit={(e) => { e.preventDefault(); void enregistrer(); }}>
        <label htmlFor="projet-nom">Nom du projet</label>
        <input id="projet-nom" className="champ" maxLength={60} placeholder="Vacances, voiture…" value={nom} onChange={(e) => setNom(e.target.value)} />

        {urgence && (
          <>
            <label htmlFor="projet-mode">Comment fixer la somme à atteindre ?</label>
            <select id="projet-mode" className="champ" value={modeUrgence} onChange={(e) => setModeUrgence(e.target.value as 'montant' | 'mois')}>
              <option value="mois">En mois de dépenses essentielles</option>
              <option value="montant">Un montant que je choisis</option>
            </select>
          </>
        )}
        {urgence && modeUrgence === 'mois' ? (
          <>
            <label htmlFor="projet-mois">Nombre de mois à couvrir</label>
            <select id="projet-mois" className="champ" value={mois} onChange={(e) => setMois(Number(e.target.value))}>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n} mois</option>)}
            </select>
            <p className="note">Soit {montant(cibleCalculee)}.</p>
          </>
        ) : (
          <>
            <label htmlFor="projet-cible">Somme à atteindre (€)</label>
            <input id="projet-cible" className="champ" inputMode="decimal" placeholder="1500" value={cible} onChange={(e) => setCible(e.target.value)} />
          </>
        )}

        <label htmlFor="projet-epargne">Déjà épargné (€)</label>
        <input id="projet-epargne" className="champ" inputMode="decimal" placeholder="Laisser vide si inconnu" value={epargne} onChange={(e) => setEpargne(e.target.value)} />

        <label htmlFor="projet-versement">À mettre de côté chaque mois (€)</label>
        <input id="projet-versement" className="champ" inputMode="decimal" placeholder="100" value={versement} onChange={(e) => { setVersement(e.target.value); setDate(''); }} />

        <label htmlFor="projet-date">Ou : je veux être prêt pour le (calcule la somme par mois)</label>
        <input id="projet-date" className="champ" type="date" min={aujourdhui} value={date} onChange={(e) => calculer(e.target.value)} />

        {plan && (
          <p className="note" role="status">
            {plan.atteint
              ? 'La somme est déjà atteinte.'
              : plan.dateAtteinte
                ? `Objectif atteint ${quand(plan.dateAtteinte, aujourdhui)}, en ${plan.versements} versement${plan.versements! > 1 ? 's' : ''}.`
                : 'À ce rythme, l’objectif n’est pas atteint.'}
          </p>
        )}
        {erreur && <p role="alert" className="note note-attention">{erreur}</p>}
        <div className="modifier-operation-actions">
          <button type="submit" className="bouton bouton-principal" disabled={enCours}>{enCours ? 'Enregistrement…' : 'Enregistrer'}</button>
          <button type="button" className="bouton" disabled={enCours} onClick={onFerme}>Annuler</button>
        </div>
      </form>
    </Carte>
  );
}

/** Carte d'un projet : progression, date estimée, ajout ou retrait d'argent. */
export function CarteProjet({
  config, objectif, periode, aujourdhui, teinte, onModifier,
}: {
  config: Configuration;
  /** Cible du fonds d'urgence déjà résolue. */
  objectif: ObjectifEpargne;
  periode: string;
  aujourdhui: string;
  teinte: number;
  onModifier: () => void;
}) {
  const [mouvement, setMouvement] = useState<'ajouter' | 'retirer' | null>(null);
  const [texte, setTexte] = useState('');
  const [erreur, setErreur] = useState<string | null>(null);
  const [enCours, setEnCours] = useState(false);
  const plan = planifierProjet(config, objectif, periode);
  const { objectifTotal, montantActuel, versementMensuelCible } = objectif;
  const progression = objectifTotal && montantActuel !== null ? Math.min(1, montantActuel / objectifTotal) : null;

  const agir = async (action: () => Promise<void>) => {
    setEnCours(true);
    setErreur(null);
    try { await action(); setMouvement(null); setTexte(''); }
    catch (e) { setErreur(messageDe(e)); }
    finally { setEnCours(false); }
  };
  const ouvrir = (sens: 'ajouter' | 'retirer') => {
    setErreur(null);
    setMouvement(sens);
    setTexte(sens === 'ajouter' ? enTexte(versementMensuelCible) : '');
  };
  const valider = () => {
    const v = lireMontant(texte);
    if (!v) { setErreur('Indiquez un montant. Exemple : 100'); return; }
    void agir(() => mouvementProjet(objectif.id, mouvement === 'retirer' ? -v : v));
  };

  return (
    <section className={`carte-objectif objectif-teinte-${teinte % 3}`}>
      <p className="objectif-nom">{objectif.nom}</p>
      <p className="objectif-cible">{objectifTotal ? montant(objectifTotal) : 'À configurer'}</p>
      <p className="objectif-date">
        {!objectifTotal
          ? 'Touchez « Configurer » pour fixer la somme à atteindre.'
          : montantActuel === null
            ? 'Indiquez ce que vous avez déjà épargné, avec « Modifier ».'
            : plan.atteint
              ? 'Objectif atteint. Bravo !'
              : plan.dateAtteinte
                ? `${montant(versementMensuelCible)} par mois → ${quand(plan.dateAtteinte, aujourdhui)}`
                : 'Indiquez une somme par mois pour estimer la date.'}
      </p>
      {progression !== null && (
        <>
          <p className="objectif-pourcent">{pourcent(progression)}</p>
          <div className="objectif-barre" role="progressbar" aria-label={objectif.nom} aria-valuenow={Math.round(progression * 100)}>
            <span style={{ width: `${progression * 100}%` }} />
          </div>
        </>
      )}
      <div className="objectif-tuiles">
        <div><span>Épargné</span><strong>{montant(montantActuel)}</strong></div>
        <div><span>Restant</span><strong>{montant(plan.restant)}</strong></div>
      </div>

      {mouvement ? (
        <form className="objectif-actions" onSubmit={(e) => { e.preventDefault(); valider(); }}>
          <input
            className="champ" inputMode="decimal" autoFocus
            aria-label={mouvement === 'ajouter' ? 'Somme à ajouter (€)' : 'Somme à retirer (€)'}
            value={texte} onChange={(e) => setTexte(e.target.value)}
          />
          <button type="submit" disabled={enCours}>{mouvement === 'ajouter' ? 'Ajouter' : 'Retirer'}</button>
          <button type="button" disabled={enCours} onClick={() => { setMouvement(null); setErreur(null); }}>Annuler</button>
        </form>
      ) : (
        <div className="objectif-actions">
          {objectifTotal && montantActuel !== null && <button onClick={() => ouvrir('ajouter')}>+ Ajouter</button>}
          {objectifTotal && montantActuel !== null && montantActuel > 0 && <button onClick={() => ouvrir('retirer')}>− Retirer</button>}
          <button onClick={onModifier}>{objectifTotal ? 'Modifier' : 'Configurer'}</button>
          {objectif.type !== 'urgence' && (
            <button
              disabled={enCours}
              onClick={() => {
                if (confirm(`Supprimer le projet « ${objectif.nom} » ? Vos opérations et votre argent ne sont pas touchés.`)) {
                  void agir(() => supprimerProjet(objectif.id));
                }
              }}
            >
              Supprimer
            </button>
          )}
        </div>
      )}
      {erreur && <p role="alert" className="objectif-erreur">{erreur}</p>}
    </section>
  );
}
