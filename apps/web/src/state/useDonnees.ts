import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type JustificatifLocal } from '../db/dexie.ts';
import {
  chargerConfiguration,
  configurationLocale,
  configurationParDefaut,
} from '../db/repository.ts';
import { useAujourdhui } from './useAujourdhui.ts';
import { statutJustificatif, type StatutJustificatif } from '@budget/core/src/justificatifs.ts';
import type { Configuration, Transaction } from '@budget/core/src/types.ts';

/**
 * Chargement de la configuration, hors ligne d'abord.
 *
 * Ordre : cache Dexie → affichage immédiat, puis rafraîchissement depuis
 * Supabase en arrière-plan. L'écran ne reste jamais vide en attendant le
 * réseau, et fonctionne intégralement sans lui.
 */
export function useConfiguration(): { config: Configuration; source: 'cache' | 'distant' | 'defaut' } {
  const [source, setSource] = useState<'cache' | 'distant' | 'defaut'>('defaut');
  // Rechargée chaque jour : le jour de la paie ouvre un cycle, donc ses enveloppes.
  const aujourdhui = useAujourdhui();

  useEffect(() => {
    let annule = false;
    void (async () => {
      const cache = await configurationLocale();
      if (cache && !annule) setSource('cache');
      const distante = await chargerConfiguration(aujourdhui);
      if (distante && !annule) setSource('distant');
    })();
    return () => { annule = true; };
  }, [aujourdhui]);

  // Lecture EN DIRECT du cache local (comme `useTransactions`) : toute
  // écriture qui touche la configuration (rafraîchissement réseau, création
  // de catégorie, changement de solde...) met immédiatement à jour tous les
  // écrans qui l'affichent, sans attendre un remontage complet de
  // l'application — c'était le cas avant (config restait figée tant que
  // l'écran ne se démontait pas).
  const configBrute = useLiveQuery(() => configurationLocale(), [], null) ?? configurationParDefaut;

  // Point UNIQUE de tri : tous les écrans lisent leurs catégories via ce
  // hook (aucun n'appelle `configurationLocale`/`chargerConfiguration`
  // directement), donc les trier ici suffit à garantir l'ordre alphabétique
  // PARTOUT — y compris juste après la création d'une nouvelle catégorie,
  // qui arriverait sinon en dernière position (ordre d'insertion en base,
  // sans aucune signification pour l'utilisateur).
  const config = useMemo<Configuration>(
    () => ({
      ...configBrute,
      categories: [...configBrute.categories].sort((a, b) =>
        a.nom.localeCompare(b.nom, 'fr', { sensitivity: 'base' }),
      ),
    }),
    [configBrute],
  );

  return { config, source };
}

export function useTransactions(): Transaction[] {
  return useLiveQuery(() => db.transactions.toArray(), [], []) ?? [];
}

export function useOutboxCount(): number {
  return useLiveQuery(() => db.outbox.count(), [], 0) ?? 0;
}

export interface LigneJustificatif {
  justificatif: JustificatifLocal;
  transaction: Transaction | undefined;
  statut: StatutJustificatif;
}

/** Un justificatif par transaction (v1) — voir `packages/core/src/justificatifs.ts`. */
export function useJustificatifs(): LigneJustificatif[] {
  const recus = useLiveQuery(() => db.receipts.toArray(), [], []) ?? [];
  const transactions = useTransactions();

  return recus
    .map((justificatif) => {
      const transaction = transactions.find((t) => t.id === justificatif.transactionId);
      return { justificatif, transaction, statut: statutJustificatif(transaction) };
    })
    .sort((a, b) => (a.justificatif.creeLe < b.justificatif.creeLe ? 1 : -1));
}
