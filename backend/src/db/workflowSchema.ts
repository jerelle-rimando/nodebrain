import type { Database as SqlJsDatabase } from 'sql.js';

// Recorded browser workflows: a site agent owns workflows; a workflow is a
// chain of immutable versions, each holding its own copy of the steps; runs
// record which version they executed.
//
// Everything here is additive and idempotent across startups: new tables
// and indexes (IF NOT EXISTS), and new columns with a constant default, each
// added only when PRAGMA table_info says it's missing (addColumn). Nothing
// is dropped, renamed or rebuilt. A per-step setting is a column, not a side
// table, because every version holds its own copy of the steps: a version
// made by a fix carries it forward, and a rollback takes it back.
//
// Integrity rules live in workflowRepository.ts, not in the schema:
// - No FOREIGN KEY clauses. Nothing sets PRAGMA foreign_keys, and sql.js's
//   export() (run on every persist) reopens the database, which would reset
//   that pragma anyway. Cascades are done by the repository.
// - No CHECK constraints on enum-like columns (action, status, ...). SQLite
//   can't ALTER a CHECK, so adding a value later would mean rebuilding the
//   table on every install. The repository validates these instead.
//
// Secret values never sit in a plaintext column. Where a value can be secret
// there are two columns: `<name>` (plaintext, NULL when secret) and
// `<name>_enc` (vault ciphertext from encryptValue, NULL when not secret).
// A reader that forgets to decrypt sees NULL or ciphertext, never the secret.
export function migrateWorkflowTables(db: SqlJsDatabase): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS site_agents (
      id TEXT PRIMARY KEY,
      site_key TEXT NOT NULL,
      name TEXT NOT NULL,
      emoji TEXT,
      start_url TEXT NOT NULL,
      credential_id TEXT,
      profile_dir TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflows (
      id TEXT PRIMARY KEY,
      site_agent_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      current_version_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_versions (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      number INTEGER NOT NULL,
      parent_version_id TEXT,
      reason TEXT NOT NULL,
      repaired_step_key TEXT,
      from_run_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_steps (
      id TEXT PRIMARY KEY,
      version_id TEXT NOT NULL,
      step_key TEXT NOT NULL,
      position INTEGER NOT NULL,
      action TEXT NOT NULL,
      locator TEXT,
      fingerprint TEXT NOT NULL DEFAULT '{}',
      page_alias TEXT NOT NULL DEFAULT 'page',
      origin TEXT,
      args TEXT NOT NULL DEFAULT '{}',
      value_source TEXT NOT NULL DEFAULT 'none',
      value_target TEXT,
      literal_value TEXT,
      literal_value_enc TEXT,
      literal_secret INTEGER NOT NULL DEFAULT 0,
      field_id TEXT,
      credential_part TEXT,
      signals TEXT NOT NULL DEFAULT '[]',
      requires_confirmation INTEGER NOT NULL DEFAULT 0,
      snapshot_path TEXT,
      optional INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS workflow_fields (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      key TEXT NOT NULL,
      label TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'text',
      secret INTEGER NOT NULL DEFAULT 0,
      recorded_value TEXT,
      recorded_value_enc TEXT,
      required INTEGER NOT NULL DEFAULT 1,
      position INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      version_id TEXT NOT NULL,
      site_agent_id TEXT NOT NULL,
      trigger TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      inputs TEXT NOT NULL DEFAULT '{}',
      failed_step_key TEXT,
      error TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );
    -- Icons people picked for workflows, from when each workflow row had its
    -- own emoji. No longer read: rows show their site's favicon. Kept so
    -- older installs' data is left untouched.
    CREATE TABLE IF NOT EXISTS workflow_icons (
      workflow_id TEXT PRIMARY KEY,
      emoji TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_run_steps (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      step_key TEXT NOT NULL,
      position INTEGER NOT NULL,
      status TEXT NOT NULL,
      resolved_by TEXT,
      duration_ms INTEGER,
      url TEXT,
      error TEXT,
      screenshot_path TEXT,
      created_at TEXT NOT NULL
    );

    -- Named in the data-model report.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_site_agents_site_key ON site_agents(site_key);
    CREATE INDEX IF NOT EXISTS idx_workflow_steps_version_position ON workflow_steps(version_id, position);
    CREATE INDEX IF NOT EXISTS idx_workflow_runs_workflow_started ON workflow_runs(workflow_id, started_at);

    -- Added: lookups and cascades the repository does on every call.
    CREATE INDEX IF NOT EXISTS idx_workflows_site_agent ON workflows(site_agent_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_versions_number ON workflow_versions(workflow_id, number);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_steps_version_key ON workflow_steps(version_id, step_key);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_fields_key ON workflow_fields(workflow_id, key);
    CREATE INDEX IF NOT EXISTS idx_workflow_run_steps_run ON workflow_run_steps(run_id, position);
  `);

  // Installs from before optional steps. Fresh ones have it from CREATE TABLE.
  addColumn(db, 'workflow_steps', 'optional', 'INTEGER NOT NULL DEFAULT 0');
  // The choices a question offered when recorded (Yes / No), as JSON, for
  // the run form. NULL for typed values.
  addColumn(db, 'workflow_fields', 'choices', 'TEXT');
  // The picture of the page when the run ended (replay/finalPicture.ts),
  // under <data>/workflow-runs/<run id>/. NULL when none was taken.
  addColumn(db, 'workflow_runs', 'final_screenshot_path', 'TEXT');
  // Playwright's own message when a step failed, after the run's redact().
  // For finding out afterwards why a step failed; never sent to the app.
  // NULL when there was none, or when a saved sign-in was used in the run.
  addColumn(db, 'workflow_run_steps', 'raw_error', 'TEXT');

  // Spreadsheet batches (replay/batchRunner.ts, db/batchRepository.ts): a
  // workflow run once per row of a sheet. sheet_file and folder are full
  // paths, handed over by Electron main (batch/pickedPaths.ts) and never
  // sent to the page. sheet_hash: SHA-256 of the sheet's bytes when the
  // batch started (or last resumed). mapping: JSON { field key: column }.
  //
  // A row's row_hash covers its mapped values except secret ones; no cell
  // value is stored. A row is set to 'running', and that is on disk, before
  // its run starts: a row still 'running' at startup becomes 'unsure', since
  // nobody knows whether the site got it (reconcileBatchRows). superseded:
  // a row from before the sheet changed that no longer matches any row in it.
  db.run(`
    CREATE TABLE IF NOT EXISTS workflow_batches (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      sheet_file TEXT NOT NULL,
      sheet_name TEXT NOT NULL,
      sheet_hash TEXT NOT NULL,
      sheet_tab TEXT,
      folder TEXT,
      mapping TEXT NOT NULL DEFAULT '{}',
      id_column TEXT,
      status TEXT NOT NULL DEFAULT 'setup',
      paused_because TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    );
    CREATE TABLE IF NOT EXISTS workflow_batch_rows (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      row_number INTEGER NOT NULL,
      row_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      outcome TEXT,
      run_id TEXT,
      reason TEXT,
      started_at TEXT,
      finished_at TEXT,
      superseded INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_workflow_batches_workflow ON workflow_batches(workflow_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_workflow_batch_rows_batch ON workflow_batch_rows(batch_id, row_number);
  `);
}

// Same guard as database.ts's own column migrations: an unguarded ADD COLUMN
// throws "duplicate column name" on the next startup and the app can't open.
function addColumn(db: SqlJsDatabase, table: string, column: string, definition: string): void {
  const stmt = db.prepare(`PRAGMA table_info(${table})`);
  const cols: string[] = [];
  while (stmt.step()) cols.push((stmt.getAsObject() as { name: string }).name);
  stmt.free();
  if (cols.length > 0 && !cols.includes(column)) db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
