import { obtenirSupabase } from '../lib/supabase.ts';
import { ecrireMeta, lireMeta } from './dexie.ts';
import { chargerConfiguration, configurationLocale, patcherCacheConfiguration } from './repository.ts';
import { bornesCycle, cycleDe, type ReglageCycle } from '@budget/core/src/cycle.ts';
import { periodeDe } from '@budget/core/src/periode.ts';
import { aujourdhuiISO } from '../lib/format.ts';
import type { RegleCategorisation } from '../import/regles.ts';
import type { ObjectifEpargne, Categorie, ChargeRecurrente, LigneBudget, NatureCategorie, RevenuRecurrent } from '@budget/core/src/types.ts';

/**
 * Écritures de configuration : catégories, enveloppes, activation des
 * éléments récurrents, règles de catégorisation.
 *
 * Ces écritures ne passent PAS par la file `outbox` des transactions :
 * modifier une enveloppe hors ligne puis synchroniser plus tard produirait
 * un budget affiché différent du budget réel pendant un temps indéterminé.
 * Elles exigent donc le réseau, et le disent clairement.
 */

export class HorsLigne extends Error {
  constructor() {
    super('Modification impossible hors ligne : reconnectez-vous pour l’enregistrer.');
  }
}

async function client() {
  const supabase = await obtenirSupabase();
  if (!supabase || !navigator.onLine) throw new HorsLigne();
  return supabase;
}

/* ------------------------------------------------------------------ */
/* Projets d'épargne                                                   */
/* ------------------------------------------------------------------ */

async function sessionEpargne() {
  const supabase = await client();
  const { data: session } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (!userId) throw new Error('Session absente.');
  return { supabase, userId };
}

/**
 * L'objectif mensuel global est la SOMME des versements prévus : sans cela,
 * un projet de plus ne ferait que diluer les autres.
 */
async function recalculerObjectifMensuel({ supabase, userId }: Awaited<ReturnType<typeof sessionEpargne>>) {
  const { data, error } = await supabase.from('savings_goals')
    .select('monthly_target_cents').eq('user_id', userId).is('deleted_at', null);
  if (error) throw new Error(error.message);
  const total = (data as { monthly_target_cents: number }[]).reduce((s, o) => s + Number(o.monthly_target_cents), 0);
  const { error: e } = await supabase.from('users').update({ savings_target_cents: total }).eq('id', userId);
  if (e) throw new Error(e.message);
  await chargerConfiguration(aujourdhuiISO());
}

export async function enregistrerProjet(projet: {
  id?: string;
  nom: string;
  type: ObjectifEpargne['type'];
  objectifTotal: number | null;
  montantActuel: number | null;
  versementMensuel: number;
  priorite: number;
}): Promise<void> {
  const s = await sessionEpargne();
  const { error } = await s.supabase.from('savings_goals').upsert({
    id: projet.id ?? crypto.randomUUID(),
    user_id: s.userId,
    name: projet.nom,
    type: projet.type,
    // La cible du fonds d'urgence est calculée, jamais figée ici.
    target_cents: projet.type === 'urgence' ? null : projet.objectifTotal,
    current_amount_cents: projet.montantActuel,
    current_amount_as_of: projet.montantActuel === null ? null : aujourdhuiISO(),
    monthly_target_cents: projet.versementMensuel,
    priority: projet.priorite,
  }, { onConflict: 'id' });
  if (error) throw new Error(error.message);
  await recalculerObjectifMensuel(s);
}

export async function supprimerProjet(id: string): Promise<void> {
  const s = await sessionEpargne();
  const { error } = await s.supabase.from('savings_goals')
    .update({ deleted_at: new Date().toISOString() }).eq('id', id);
  if (error) throw new Error(error.message);
  await recalculerObjectifMensuel(s);
}

/** Ajoute (ou retire, si négatif) une somme à l'épargne constituée d'un projet. */
export async function mouvementProjet(id: string, delta: number): Promise<void> {
  const { supabase } = await sessionEpargne();
  const { data, error } = await supabase.from('savings_goals')
    .select('current_amount_cents').eq('id', id).single();
  if (error) throw new Error(error.message);
  const avant = data.current_amount_cents as number | null;
  if (avant === null) throw new Error('Indiquez d’abord la somme déjà épargnée, avec « Modifier ».');
  const apres = Number(avant) + delta;
  if (apres < 0) throw new Error('Vous ne pouvez pas retirer plus que la somme épargnée.');
  // Condition sur l'ancienne valeur : un versement saisi au même moment sur un autre appareil n'est pas écrasé.
  const { data: ecrit, error: e } = await supabase.from('savings_goals')
    .update({ current_amount_cents: apres, current_amount_as_of: aujourdhuiISO() })
    .eq('id', id).eq('current_amount_cents', avant).select('id');
  if (e) throw new Error(e.message);
  if (!ecrit?.length) throw new Error('Le solde vient de changer ailleurs. Réessayez.');
  await chargerConfiguration(aujourdhuiISO());
}

/** Cible du fonds d'urgence : un montant fixe, ou un nombre de mois de dépenses essentielles. */
export async function enregistrerCibleUrgence(cible: { montant: number } | { mois: number }): Promise<void> {
  const { supabase, userId } = await sessionEpargne();
  const { error } = await supabase.from('emergency_fund_settings').upsert({
    user_id: userId,
    mode: 'montant' in cible ? 'manuel' : 'depenses_essentielles',
    manual_target_cents: 'montant' in cible ? cible.montant : null,
    months_count: 'mois' in cible ? cible.mois : null,
  }, { onConflict: 'user_id' });
  if (error) throw new Error(error.message);
}

/* ------------------------------------------------------------------ */
/* Cycle budgétaire                                                    */
/* ------------------------------------------------------------------ */

/** Change le découpage des cycles. Ne touche à aucune opération : seule leur répartition est recalculée. */
export async function enregistrerReglageCycle(reglage: ReglageCycle): Promise<void> {
  const supabase = await client();
  const { data: session } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (!userId) throw new Error('Session absente.');

  const { error } = await supabase.from('users').update({ budget_cycle: reglage }).eq('id', userId);
  if (error) throw new Error(`Réglage non enregistré : ${error.message}`);

  await patcherCacheConfiguration((c) => ({ ...c, reglageCycle: reglage }));
  // Le cycle courant a pu changer, donc ses enveloppes aussi.
  await chargerConfiguration(aujourdhuiISO());
}

/* ------------------------------------------------------------------ */
/* Catégories                                                          */
/* ------------------------------------------------------------------ */

export async function enregistrerCategorie(categorie: {
  id?: string;
  nom: string;
  nature: NatureCategorie;
  criticite: 'essentielle' | 'semi_essentielle' | 'non_essentielle' | null;
}): Promise<void> {
  const supabase = await client();
  const { data: session } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (!userId) throw new Error('Session absente.');

  const id = categorie.id ?? crypto.randomUUID();
  const { error } = await supabase.from('categories').upsert(
    {
      id,
      user_id: userId,
      name: categorie.nom,
      nature: categorie.nature,
      criticality: categorie.criticite,
    },
    { onConflict: 'id' },
  );
  if (error) throw new Error(error.message);

  // Sans ce correctif, la nouvelle catégorie ne serait visible qu'après un
  // rechargement complet de l'application (le cache local, seul lu par les
  // écrans, ne le saurait sinon qu'au prochain `chargerConfiguration`).
  const nouvelle: Categorie = {
    id,
    nom: categorie.nom,
    nature: categorie.nature,
    criticite: categorie.criticite ?? undefined,
  };
  await patcherCacheConfiguration((c) => ({
    ...c,
    categories: c.categories.some((x) => x.id === id)
      ? c.categories.map((x) => (x.id === id ? nouvelle : x))
      : [...c.categories, nouvelle],
  }));
}

/**
 * Suppression LOGIQUE. Une catégorie supprimée physiquement emporterait le
 * rattachement de toutes les transactions passées.
 */
export async function archiverCategorie(id: string): Promise<void> {
  const supabase = await client();
  const { error } = await supabase
    .from('categories')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw new Error(error.message);
  await patcherCacheConfiguration((c) => ({
    ...c,
    categories: c.categories.filter((x) => x.id !== id),
  }));
}

/* ------------------------------------------------------------------ */
/* Enveloppes budgétaires                                              */
/* ------------------------------------------------------------------ */

/**
 * Résout les périodes ciblées par une modification d'enveloppe : la période
 * donnée seule, ou elle et toutes celles qui suivent. Partagé entre
 * `definirEnveloppe` et `supprimerEnveloppe` — les deux doivent cibler
 * exactement le même ensemble de mois.
 */
async function periodesCiblees(
  periode: string,
  moisSuivantsInclus: boolean,
): Promise<{ userId: string; ids: string[] }> {
  const supabase = await client();
  const { data: session } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (!userId) throw new Error('Session absente.');

  const [annee, mois] = periode.split('-').map(Number);

  const { data: periodes, error } = await supabase
    .from('budget_periods')
    .select('id, year, month')
    .eq('user_id', userId);
  if (error) throw new Error(error.message);

  const cibles = (periodes ?? []).filter((p) => {
    const apres = p.year > annee || (p.year === annee && p.month >= mois);
    return moisSuivantsInclus ? apres : p.year === annee && p.month === mois;
  });

  return { userId, ids: cibles.map((p) => p.id) };
}

/**
 * Met à jour l'enveloppe d'une catégorie pour une période, et pour toutes
 * les périodes suivantes si demandé — c'est presque toujours l'intention
 * réelle quand on ajuste un budget récurrent. Sert aussi bien à créer une
 * NOUVELLE enveloppe (aucune ligne n'existe encore pour cette catégorie)
 * qu'à en modifier une existante : `upsert` couvre les deux.
 */
export async function definirEnveloppe(
  periode: string,
  categorieId: string,
  montantCents: number,
  moisSuivantsInclus: boolean,
): Promise<number> {
  const supabase = await client();
  const { userId, ids } = await periodesCiblees(periode, moisSuivantsInclus);
  if (ids.length === 0) return 0;

  const { error } = await supabase.from('budgets').upsert(
    ids.map((periodId) => ({
      user_id: userId,
      period_id: periodId,
      category_id: categorieId,
      planned_cents: montantCents,
    })),
    { onConflict: 'period_id,category_id' },
  );
  if (error) throw new Error(error.message);

  // Le cache ne porte que la période COURANTE (celle chargée au dernier
  // `chargerConfiguration`) : la corriger ici suffit, `periodesCiblees`
  // (mois suivants) n'a rien à y refléter tant qu'on n'y est pas encore.
  const ligne: LigneBudget = { categorieId, montantPrevu: montantCents };
  await patcherCacheConfiguration((c) => ({
    ...c,
    budgetVariable: c.budgetVariable.some((l) => l.categorieId === categorieId)
      ? c.budgetVariable.map((l) => (l.categorieId === categorieId ? ligne : l))
      : [...c.budgetVariable, ligne],
  }));

  return ids.length;
}

/**
 * Retire l'enveloppe d'une catégorie — la catégorie elle-même n'est pas
 * touchée, seule sa ligne de budget disparaît (le mois en cours, et les
 * suivants si demandé). Contrairement aux transactions, une ligne de
 * budget n'a pas de valeur historique propre : c'est un montant PRÉVU, pas
 * un fait passé — la suppression est donc physique, pas logique.
 */
export async function supprimerEnveloppe(
  periode: string,
  categorieId: string,
  moisSuivantsInclus: boolean,
): Promise<number> {
  const supabase = await client();
  const { ids } = await periodesCiblees(periode, moisSuivantsInclus);
  if (ids.length === 0) return 0;

  const { error } = await supabase
    .from('budgets')
    .delete()
    .eq('category_id', categorieId)
    .in('period_id', ids);
  if (error) throw new Error(error.message);

  await patcherCacheConfiguration((c) => ({
    ...c,
    budgetVariable: c.budgetVariable.filter((l) => l.categorieId !== categorieId),
  }));

  return ids.length;
}

/* ------------------------------------------------------------------ */
/* Revenus et charges récurrentes                                      */
/* ------------------------------------------------------------------ */

/** Le cache local ne porte que les éléments ACTIFS (comme `chargerConfiguration`, filtré côté requête). */
function retirerDuCache(table: 'recurring_incomes' | 'recurring_expenses', id: string) {
  return patcherCacheConfiguration((c) =>
    table === 'recurring_incomes'
      ? { ...c, revenus: c.revenus.filter((r) => r.id !== id) }
      : { ...c, charges: c.charges.filter((ch) => ch.id !== id) },
  );
}

export async function activerRecurrent(
  table: 'recurring_incomes' | 'recurring_expenses',
  id: string,
  actif: boolean,
): Promise<void> {
  const supabase = await client();
  const { error } = await supabase.from(table).update({ is_active: actif }).eq('id', id);
  if (error) throw new Error(error.message);

  // Désactiver retire l'élément du cache (comme du prochain chargement
  // distant, filtré sur `is_active`) ; réactiver n'a pas d'UI pour l'instant
  // (rien à ajouter au cache sans re-questionner le serveur).
  if (!actif) await retirerDuCache(table, id);
}

export async function enregistrerRevenuRecurrent(revenu: {
  id?: string;
  nom: string;
  montant: number;
  jour: number | null;
}): Promise<void> {
  const supabase = await client();
  const { data: session } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (!userId) throw new Error('Session absente.');

  const id = revenu.id ?? crypto.randomUUID();
  const { error } = await supabase.from('recurring_incomes').upsert(
    {
      id,
      user_id: userId,
      name: revenu.nom,
      amount_cents: revenu.montant,
      day_of_month: revenu.jour,
    },
    { onConflict: 'id' },
  );
  if (error) throw new Error(error.message);

  // Sans ce correctif, le revenu modifié (ex. jour de versement renseigné)
  // ne serait à jour qu'après un rechargement complet de l'application.
  const nouveau = { id, nom: revenu.nom, montant: revenu.montant, jour: revenu.jour } satisfies RevenuRecurrent;
  await patcherCacheConfiguration((c) => ({
    ...c,
    revenus: c.revenus.some((r) => r.id === id)
      ? // Fusion : le début et la fin ne sont pas modifiables ici, ils sont conservés.
        c.revenus.map((r) => (r.id === id ? { ...r, ...nouveau } : r))
      : [...c.revenus, nouveau],
  }));
}

export async function enregistrerChargeRecurrente(charge: {
  id?: string;
  nom: string;
  montant: number;
  jour: number | null;
  categorieId: string;
}): Promise<void> {
  const supabase = await client();
  const { data: session } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (!userId) throw new Error('Session absente.');

  const id = charge.id ?? crypto.randomUUID();
  const { error } = await supabase.from('recurring_expenses').upsert(
    {
      id,
      user_id: userId,
      name: charge.nom,
      amount_cents: charge.montant,
      day_of_month: charge.jour,
      category_id: charge.categorieId,
    },
    { onConflict: 'id' },
  );
  if (error) throw new Error(error.message);

  const nouvelle = {
    id, nom: charge.nom, montant: charge.montant, jour: charge.jour, categorieId: charge.categorieId,
  } satisfies ChargeRecurrente;
  await patcherCacheConfiguration((c) => ({
    ...c,
    charges: c.charges.some((ch) => ch.id === id)
      ? c.charges.map((ch) => (ch.id === id ? { ...ch, ...nouvelle } : ch))
      : [...c.charges, nouvelle],
  }));
}

/**
 * Suppression LOGIQUE : un revenu ou une charge récurrente supprimé reste
 * dans l'historique (utile pour comprendre un mois passé), contrairement à
 * « Désactiver » qui reste réversible et visible dans l'écran.
 */
export async function supprimerRecurrent(
  table: 'recurring_incomes' | 'recurring_expenses',
  id: string,
): Promise<void> {
  const supabase = await client();
  const { error } = await supabase
    .from(table)
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw new Error(error.message);
  await retirerDuCache(table, id);
}

/* ------------------------------------------------------------------ */
/* Règles de catégorisation                                            */
/* ------------------------------------------------------------------ */

const CLE_REGLES = 'regles';

/** Règles en cache : la catégorisation d'un import fonctionne hors ligne. */
export async function reglesLocales(): Promise<RegleCategorisation[]> {
  return lireMeta<RegleCategorisation[]>(CLE_REGLES, []);
}

export async function chargerRegles(): Promise<RegleCategorisation[]> {
  const supabase = await obtenirSupabase();
  if (!supabase || !navigator.onLine) return reglesLocales();

  const { data, error } = await supabase
    .from('categorization_rules')
    .select('*')
    .order('priority', { ascending: true });
  if (error) return reglesLocales();

  const regles: RegleCategorisation[] = (data ?? []).map((r) => ({
    id: r.id as string,
    motif: r.pattern as string,
    typeCorrespondance: r.match_type as RegleCategorisation['typeCorrespondance'],
    categorieId: r.category_id as string,
    priorite: Number(r.priority),
    autoValider: Boolean(r.auto_validate),
    active: Boolean(r.is_active),
  }));
  await ecrireMeta(CLE_REGLES, regles);
  return regles;
}

export async function enregistrerRegle(regle: Omit<RegleCategorisation, 'id'> & { id?: string }): Promise<void> {
  const supabase = await client();
  const { data: session } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (!userId) throw new Error('Session absente.');

  const { error } = await supabase.from('categorization_rules').upsert(
    {
      id: regle.id ?? crypto.randomUUID(),
      user_id: userId,
      category_id: regle.categorieId,
      pattern: regle.motif,
      match_type: regle.typeCorrespondance,
      priority: regle.priorite,
      auto_validate: regle.autoValider,
      is_active: regle.active,
    },
    { onConflict: 'id' },
  );
  if (error) throw new Error(error.message);
  await chargerRegles();
}

export async function supprimerRegle(id: string): Promise<void> {
  const supabase = await client();
  const { error } = await supabase.from('categorization_rules').delete().eq('id', id);
  if (error) throw new Error(error.message);
  await chargerRegles();
}

/** Enregistre la sélection seule, en un lot, sans toucher aux autres cycles. */
export async function enregistrerEnveloppesMensuelles(periode: string, lignes: LigneBudget[]): Promise<void> {
  const locale = await configurationLocale();
  const courante = cycleDe(aujourdhuiISO(), locale?.reglageCycle);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periode) || periode < courante) {
    throw new Error('Choisissez le cycle en cours ou un cycle à venir.');
  }
  if (lignes.length === 0 || lignes.some((l) => !Number.isSafeInteger(l.montantPrevu) || l.montantPrevu < 0)) {
    throw new Error('Vérifiez les montants à enregistrer.');
  }
  const supabase = await client();
  const { data: session, error: erreurSession } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (erreurSession || !userId) throw new Error('Connectez-vous pour enregistrer ce cycle.');
  const ids = [...new Set(lignes.map((l) => l.categorieId))];
  const {data: categories, error: erreurCategories} = await supabase.from('categories')
    .select('id').eq('user_id',userId).eq('nature','variable').is('deleted_at',null).in('id', ids);
  if (erreurCategories || categories?.length !== ids.length || ids.length !== lignes.length) {
    throw new Error('Une catégorie a changé. Rechargez le budget avant de réessayer.');
  }
  // Vérifie aussi les charges configurées depuis un autre appareil. Une
  // catégorie récurrente reste protégée même si elle est de nature variable.
  const [year, month] = periode.split('-').map(Number);
  // Le cycle touche deux mois : une charge active dans l'un ou l'autre protège
  // l'enveloppe, comme dans `proposerEnveloppes`.
  const { debut: premier, fin: dernier } = bornesCycle(periode, locale?.reglageCycle);
  const moisTouches = [...new Set([Number(periodeDe(premier).slice(5)), month!])];
  const { data: charges, error: erreurCharges } = await supabase.from('recurring_expenses')
    .select('category_id,starts_on,ends_on,excluded_months').eq('user_id',userId).eq('is_active',true)
    .is('deleted_at',null).in('category_id',ids);
  if (erreurCharges || charges?.some(c=> (!c.starts_on || c.starts_on<=dernier) &&
    (!c.ends_on || c.ends_on>=premier) && moisTouches.some((m) => !c.excluded_months?.includes(m)))) {
    throw new Error('Une charge récurrente protège cette enveloppe. Rechargez le budget.');
  }

  const trouver = () => supabase.from('budget_periods')
    .select('id,is_closed').eq('user_id',userId).eq('year',year).eq('month',month).maybeSingle();
  let aEcrire = lignes;
  let {data: mois, error: erreurMois} = await trouver();
  if (erreurMois) throw new Error('Impossible de vérifier le cycle.');
  if (!mois) {
    const { error } = await supabase.from('budget_periods').upsert({user_id:userId,year,month},
      {onConflict:'user_id,year,month',ignoreDuplicates:true});
    if (error) throw new Error('Impossible de préparer ce cycle.');
    ({data:mois,error:erreurMois}=await trouver());
    // Les enveloppes affichées pour ce cycle étaient reconduites du précédent
    // (voir `chargerConfiguration`) : les écrire toutes, sinon seules les
    // lignes modifiées subsisteraient.
    if (periode === courante && locale) {
      const modifiees = new Set(lignes.map((l) => l.categorieId));
      aEcrire = [...locale.budgetVariable.filter((l) => !modifiees.has(l.categorieId)), ...lignes];
    }
  }
  if (erreurMois || !mois || mois.is_closed) throw new Error('Ce cycle est clôturé ou indisponible.');
  const periodeId = mois.id;
  const {error} = await supabase.from('budgets').upsert(aEcrire.map((l)=>({
    user_id:userId,period_id:periodeId,category_id:l.categorieId,planned_cents:l.montantPrevu,
  })),{onConflict:'period_id,category_id'});
  if (error) throw new Error('Les enveloppes n’ont pas pu être enregistrées.');
  if (periode === courante) {
    const edits=new Map(lignes.map((l)=>[l.categorieId,l]));
    await patcherCacheConfiguration(c=>({...c,budgetVariable:[
      ...c.budgetVariable.filter((l)=>!edits.has(l.categorieId)), ...lignes,
    ]}));
  }
}
