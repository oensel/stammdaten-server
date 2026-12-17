-- Super-Admin-Konsole, Systemstatus: Hintergrunddienste (Worker) melden nach jeder Runde ein Lebenszeichen.
create table dienst_lebenszeichen (
  dienst    text primary key,
  zuletzt   timestamptz not null,
  details   jsonb not null default '{}'
);
