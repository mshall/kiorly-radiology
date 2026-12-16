-- KIORLY_I18N_FR_ES (W2-RD-API): report templates may be written in French or Spanish and carry a French and a Spanish name. Additive: two new text columns with
-- empty defaults, and the language CHECK is widened (en and ar stay valid, existing rows are untouched). Report text is clinical free text: it is labelled with the
-- language it was written in, never translated or rewritten.
alter table report_templates add column if not exists name_fr text not null default '';
alter table report_templates add column if not exists name_es text not null default '';
alter table report_templates drop constraint if exists report_templates_language_check;
alter table report_templates add constraint report_templates_language_check check (language in ('en','ar','fr','es'));
