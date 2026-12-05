-- Story 3.14 (NFR-7): Daten der Person aus Tabellen ohne eigenes Modul für die DSGVO-Auskunft (maschinenlesbar, gelöschte inklusive)
create function person_auskunft_altdaten(p_id uuid) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'graduierungen', coalesce((select jsonb_agg(jsonb_build_object('verein_id', g.verein_id, 'art', g.art, 'stufe', g.stufe, 'datum', g.datum, 'urkunden_nr', g.urkunden_nr,
        'pruefer', g.pruefer, 'ort', g.ort, 'quelle', g.quelle, 'geloescht_am', g.geloescht_am) order by g.art desc, g.stufe)
      from graduierungen g join mitglieder m on m.id = g.mitglied_id where m.person_id = p_id), '[]'::jsonb),
    'lizenzen', coalesce((select jsonb_agg(jsonb_build_object('verein_id', l.verein_id, 'art', l.art, 'bezeichnung', l.bezeichnung, 'nummer', l.nummer,
        'ausgestellt_am', l.ausgestellt_am, 'gueltig_bis', l.gueltig_bis, 'aussteller', l.aussteller, 'geloescht_am', l.geloescht_am) order by l.art, l.ausgestellt_am)
      from lizenzen l join mitglieder m on m.id = l.mitglied_id where m.person_id = p_id), '[]'::jsonb),
    'erziehungsberechtigte', coalesce((select jsonb_agg(jsonb_build_object('benutzer_id', e.benutzer_id, 'verein_id', e.verein_id, 'beziehung', e.beziehung, 'geloescht_am', e.geloescht_am))
      from erziehungsberechtigte e join mitglieder m on m.id = e.mitglied_id where m.person_id = p_id), '[]'::jsonb))
$$;
