-- =====================================================================
-- 0018 — Cycle budgétaire calé sur la paie
-- =====================================================================
-- Un seul réglage, facultatif. NULL = réglage par défaut du moteur
-- (`CYCLE_PAIE_DEFAUT` dans packages/core/src/cycle.ts).
--
-- Purement additive : aucune transaction, aucune enveloppe ni aucun solde
-- n'est lu ou modifié. `budget_periods.(year, month)` garde sa forme et
-- désigne désormais le mois FINANCÉ par la paie ; les dates couvertes sont
-- calculées par le moteur, jamais stockées.
--
-- (0017 est réservé à `capital_emprunte`, déjà appliquée en production.)
-- =====================================================================

alter table public.users
  add column budget_cycle jsonb
    constraint users_budget_cycle_valide check (
      budget_cycle is null
      or (jsonb_typeof(budget_cycle) = 'object'
          and coalesce(budget_cycle ->> 'mode', '') in ('calendaire', 'paie'))
    );

comment on column public.users.budget_cycle is
  'Découpage des cycles budgétaires : {"mode":"paie","decalage":2,"typeJours":"ouvrables",'
  '"exceptions":{"AAAA-MM":"AAAA-MM-JJ"}} ou {"mode":"calendaire"}. NULL = défaut du moteur.';
