import { useState } from 'react';
import { repartitionObjectif, repartitionDuMois } from '@budget/core/src/epargne.ts';
import { cibleFondUrgence, depensesEssentielles, resoudreObjectifs } from '@budget/core/src/fondUrgence.ts';
import { situationEpargne } from '@budget/core/src/budget.ts';
import { cycleDe } from '@budget/core/src/cycle.ts';
import { faisabiliteProjets } from '@budget/core/src/projets.ts';
import { CarteProjet, FormulaireProjet } from '../components/ProjetEpargne.tsx';
import { Carte, Ligne, Valeur } from '../components/ui.tsx';
import { montant } from '../lib/format.ts';
import { useAujourdhui } from '../state/useAujourdhui.ts';
import { useConfiguration } from '../state/useDonnees.ts';

export function Epargne() {
  const { config } = useConfiguration();
  const aujourdhui = useAujourdhui();
  const periode = cycleDe(aujourdhui, config.reglageCycle);
  /** Projet en cours d'édition : son identifiant, ou « nouveau ». */
  const [edition, setEdition] = useState<string | null>(null);

  const epargne = situationEpargne(config, periode);
  const objectifs = resoudreObjectifs(config, periode);
  const faisabilite = faisabiliteProjets(config, periode);
  const cible = cibleFondUrgence(config, periode);
  const essentielles = depensesEssentielles(
    config,
    cible.periodeReference ?? periode,
    config.reglageFondUrgence.mode === 'depenses_essentielles'
      ? (config.reglageFondUrgence.inclureSemiEssentielles ?? false)
      : false,
  );
  const repartitionCible = repartitionObjectif(config, periode);
  const repartitionReelle = repartitionDuMois(config, periode);

  return (
    <div className="ecran">
      {edition ? (
        <FormulaireProjet
          key={edition}
          config={config}
          periode={periode}
          aujourdhui={aujourdhui}
          objectif={config.objectifsEpargne.find((o) => o.id === edition)}
          onFerme={() => setEdition(null)}
        />
      ) : (
        <Carte titre="Mes projets d’épargne">
          <p className="note">
            Fixez une somme à atteindre et ce que vous mettez de côté chaque mois :
            l’application calcule la date. Notez ensuite chaque virement avec « + Ajouter ».
          </p>
          <Ligne libelle="Prévu par mois, tous projets" valeur={montant(faisabilite.total)} />
          {faisabilite.manque > 0 && (
            <p className="note note-attention">
              Votre budget dégage {montant(Math.max(0, faisabilite.capacite))} dans ce cycle : il manque{' '}
              {montant(faisabilite.manque)} pour tout verser.
            </p>
          )}
          {epargne.plafondManuel !== null && epargne.plafondManuel < faisabilite.total && (
            <p className="note">
              Versement limité à {montant(epargne.plafondManuel)} pour ce cycle : les dates en tiennent compte.
            </p>
          )}
          <button className="bouton bouton-principal" onClick={() => setEdition('nouveau')}>+ Créer un projet</button>
        </Carte>
      )}

      {objectifs.map((o, i) => (
        <CarteProjet
          key={o.id}
          config={config}
          objectif={o}
          periode={periode}
          aujourdhui={aujourdhui}
          teinte={i}
          onModifier={() => { setEdition(o.id); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
        />
      ))}

      <Carte titre="Objectif mensuel">
        <Valeur texte={montant(epargne.objectifEpargne)} taille="grande" />
        <Ligne libelle="Capacité budgétaire" valeur={montant(epargne.capaciteEpargneBudgetaire)} />
        <Ligne
          libelle="Écart"
          valeur={montant(epargne.ecartObjectif)}
          ton={epargne.atteignable ? 'positif' : 'negatif'}
        />
        <Ligne libelle="Versement autorisé" valeur={montant(epargne.versementBudgetaire)} />
        <div className="colonnes">
          <div>
            <p className="duo-libelle">Répartition cible</p>
            {repartitionCible.map((r) => (
              <Ligne key={r.objectifId} libelle={r.nom} valeur={montant(r.montant)} />
            ))}
          </div>
          <div>
            <p className="duo-libelle">Répartition réelle</p>
            {repartitionReelle.map((r) => (
              <Ligne key={r.objectifId} libelle={r.nom} valeur={montant(r.montant)} />
            ))}
          </div>
        </div>
      </Carte>

      <Carte titre="Calcul de la cible du fonds d’urgence">
        <p className="note">{cible.explication}</p>
        <Ligne libelle="Charges fixes" valeur={montant(essentielles.chargesFixes)} />
        <Ligne libelle="Provisions" valeur={montant(essentielles.provisions)} />
        <Ligne
          libelle="Enveloppes essentielles"
          valeur={montant(essentielles.enveloppesEssentielles)}
        />
        <Ligne libelle="Base mensuelle" valeur={montant(cible.baseMensuelle)} />
        <Ligne libelle="Cible retenue" valeur={montant(cible.cible)} />
        <p className="note">
          Retenues : {essentielles.categoriesRetenues.join(', ')}.
        </p>
        <p className="note">Exclues : {essentielles.categoriesExclues.join(', ')}.</p>
        {essentielles.categoriesNonClassees.length > 0 && (
          <p className="note note-attention">
            Non classées, donc exclues du calcul :{' '}
            {essentielles.categoriesNonClassees.join(', ')}.
          </p>
        )}
      </Carte>
    </div>
  );
}
