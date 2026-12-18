-- Turniere & Events (hajime-pro) ist für alle Vereine immer aktiv (fuer_alle, Migration 062) und hat keinen Monatspreis mehr:
-- Kosten entstehen je Turnier (Preisstufen in einer späteren Migration). Die Monatsabrechnung und die Konsole lassen
-- Anwendungen für alle aus; der alte Monatspreis wird entfernt, damit er nirgends mehr angezeigt wird.
delete from anwendungspreise where anwendung = 'hajime-pro';
