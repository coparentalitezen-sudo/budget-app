-- Recuperee depuis Supabase (deja appliquee en production le 2026-12-18).
alter type app.transaction_type add value if not exists 'capital_emprunte';
