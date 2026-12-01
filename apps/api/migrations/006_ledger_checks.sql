-- E31: the payment ledger's own arithmetic is enforced by the database as well as by the code (additive; NOT VALID = applies to every new and updated row, existing rows are not rescanned).
alter table payments add constraint payments_ledger_arithmetic check (paid_minor >= 0 and refunded_minor >= 0 and refunded_minor <= paid_minor and paid_minor <= amount_minor) not valid;
