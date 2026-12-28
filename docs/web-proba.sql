-- Tylko lokalna sesja testowa. Tabele tymczasowe zawierają wyłącznie liczby i umowne kody.
BEGIN;
CREATE TEMP TABLE sample_w AS
SELECT i AS id, 'W' || (i % 16) AS woj, chr(65 + (i / 16) % 21) AS section,
       (i * 13) % 10000 AS capital, 'x' || i AS name_norm, i AS krs
FROM generate_series(1,750000) i;
CREATE INDEX sample_section ON sample_w(section);
CREATE INDEX sample_woj ON sample_w(woj);
CREATE TEMP TABLE sample_k AS
SELECT i AS id, (i % 750000) + 1 AS entity_id, DATE '2026-01-01' - (i/500)::int AS entry_date,
  2 + i%7 AS entry_no, CASE WHEN i % 20 = 0 THEN 'RDF/X' ELSE 'X' END AS case_signature
FROM generate_series(1,1500000) i;
CREATE INDEX sample_recent ON sample_k(entry_date DESC, id DESC);
ANALYZE sample_w;
ANALYZE sample_k;
-- A
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT id FROM sample_w WHERE woj='W1' AND section='I'
ORDER BY capital DESC NULLS LAST, ltrim(name_norm), krs LIMIT 50;
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT id,entity_id FROM sample_k WHERE entry_date <= DATE '2026-01-01'
AND entry_no > 1 AND case_signature LIKE 'RDF/%'
ORDER BY entry_date DESC, id DESC LIMIT 51 OFFSET 4950;
CREATE INDEX sample_geo ON sample_w(woj, section, capital DESC NULLS LAST);
CREATE INDEX sample_rdf ON sample_k(entry_date DESC, id DESC)
  WHERE entry_no > 1 AND case_signature LIKE 'RDF/%';
-- B
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT id FROM sample_w WHERE woj='W1' AND section='I'
ORDER BY capital DESC NULLS LAST, ltrim(name_norm), krs LIMIT 50;
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT id,entity_id FROM sample_k WHERE entry_date <= DATE '2026-01-01'
AND entry_no > 1 AND case_signature LIKE 'RDF/%'
ORDER BY entry_date DESC, id DESC LIMIT 51 OFFSET 4950;
ROLLBACK;