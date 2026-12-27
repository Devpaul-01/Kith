-- tests/sql/009_disputes_legacy_seed.sql
-- Rows the PRE-009 code could create. Load into a database built from the old
-- schema, then apply migrations/009 and run 009_disputes_remediation.sql.
-- (Used by scripts/verify-disputes-migration.sh.)
INSERT INTO users (id, email) VALUES ('10000000-0000-0000-0000-000000000001', 'legacy-009@test.invalid');
INSERT INTO workspaces (id, name, base_currency, created_by)
  VALUES ('10000000-0000-0000-0000-000000000002', 'Legacy', 'USD', '10000000-0000-0000-0000-000000000001');
INSERT INTO workspace_members (id, workspace_id, role, display_name)
  VALUES ('10000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000002', 'admin', 'Legacy Admin');
INSERT INTO containers (id, workspace_id, name, container_type, created_by, status, enable_money)
  VALUES ('10000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000002', 'Old Fund', 'event',
          '10000000-0000-0000-0000-000000000003', 'active', true);

-- three disputed entries and one resolved entry
INSERT INTO ledger_entries (id, workspace_id, container_id, entry_type, contributor_id, original_amount,
                            original_currency, base_amount, status, recorded_by)
SELECT ('10000000-0000-0000-0000-00000000010' || n)::uuid, '10000000-0000-0000-0000-000000000002',
       '10000000-0000-0000-0000-000000000004', 'contribution', '10000000-0000-0000-0000-000000000003',
       100, 'USD', 100, CASE WHEN n = 4 THEN 'resolved' ELSE 'disputed' END, '10000000-0000-0000-0000-000000000003'
  FROM generate_series(1, 4) AS n;

-- D1: whitespace-only reason (audit F08 accepted it)
INSERT INTO disputes (id, workspace_id, ledger_entry_id, raised_by, reason)
VALUES ('10000000-0000-0000-0000-000000000201', '10000000-0000-0000-0000-000000000002',
        '10000000-0000-0000-0000-000000000101', '10000000-0000-0000-0000-000000000003', '          ');
-- D2: 250 notes in the old shape (no ids), past the new cap (audit F09)
INSERT INTO disputes (id, workspace_id, ledger_entry_id, raised_by, reason, notes)
SELECT '10000000-0000-0000-0000-000000000202', '10000000-0000-0000-0000-000000000002',
       '10000000-0000-0000-0000-000000000102', '10000000-0000-0000-0000-000000000003', 'A chatty old dispute',
       jsonb_agg(jsonb_build_object('author_id', '10000000-0000-0000-0000-000000000003', 'note', 'old ' || n,
                                    'added_at', '2025-01-01T00:00:00.000Z'))
  FROM generate_series(1, 250) AS n;
-- D3: ordinary open dispute
INSERT INTO disputes (id, workspace_id, ledger_entry_id, raised_by, reason)
VALUES ('10000000-0000-0000-0000-000000000203', '10000000-0000-0000-0000-000000000002',
        '10000000-0000-0000-0000-000000000103', '10000000-0000-0000-0000-000000000003', 'An ordinary dispute');
-- D4: already resolved, with a blank resolution note and no recorded outcome
INSERT INTO disputes (id, workspace_id, ledger_entry_id, raised_by, reason, status, resolution_note, resolved_by, resolved_at)
VALUES ('10000000-0000-0000-0000-000000000204', '10000000-0000-0000-0000-000000000002',
        '10000000-0000-0000-0000-000000000104', '10000000-0000-0000-0000-000000000003', 'Resolved long ago',
        'resolved', '          ', '10000000-0000-0000-0000-000000000003', '2025-02-01T00:00:00Z');

CREATE TABLE IF NOT EXISTS _legacy_009_snapshot AS SELECT * FROM disputes;
