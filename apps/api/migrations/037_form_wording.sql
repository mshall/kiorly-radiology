-- KVF 1.10 forms (4 Dec 2026, additive): the full wording of a form (long consent text, AR and EN), part of the digest a signature attests to, and whether
-- publishing needs a legal review (null = as before: every signed form; a consent form always).
alter table form_templates add column if not exists body jsonb;
alter table form_templates add column if not exists requires_legal_review boolean;
