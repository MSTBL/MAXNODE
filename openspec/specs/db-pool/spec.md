# db-pool Specification

## Purpose
TBD - created by archiving change harden-runtime. Update Purpose after archive.
## Requirements
### Requirement: Production-tunable PostgreSQL connection pool

The PostgreSQL connection pool exported as `pool` from `src/db.js` SHALL
be constructed with explicit, environment-tunable options. The pool MUST
NOT rely on `pg` library defaults for `max`, `idleTimeoutMillis`,
`connectionTimeoutMillis`, `statement_timeout`, or `application_name`.

The configuration SHALL read the following environment variables, each
with a documented default:

| Env var                    | Default      | Meaning                                                                |
| -------------------------- | ------------ | ---------------------------------------------------------------------- |
| `PG_POOL_MAX`              | `20`         | Maximum concurrent client connections per app process                  |
| `PG_IDLE_TIMEOUT_MS`       | `30000`      | Idle client returned to pool is closed after this many ms              |
| `PG_CONNECTION_TIMEOUT_MS` | `5000`       | Time to wait for a free connection before erroring                     |
| `PG_STATEMENT_TIMEOUT_MS`  | `10000`      | `SET statement_timeout` applied to each connection                     |
| `PG_APPLICATION_NAME`      | `tree-forum` | `application_name` connection parameter, visible in `pg_stat_activity` |

Values MUST be parsed as integers. Non-numeric or non-positive values
SHALL fall back to the default for that variable.

#### Scenario: Defaults applied when no env vars set

- **WHEN** the application starts with `DATABASE_URL` set but none of the
  pool-tuning env vars set
- **THEN** the constructed `pg.Pool` has `max=20`,
  `idleTimeoutMillis=30000`, `connectionTimeoutMillis=5000`,
  `statement_timeout=10000`, and `application_name="tree-forum"`

#### Scenario: Env vars override defaults

- **WHEN** the application starts with `PG_POOL_MAX=50` and
  `PG_STATEMENT_TIMEOUT_MS=2000`
- **THEN** the constructed `pg.Pool` has `max=50` and
  `statement_timeout=2000`, and other options retain their defaults

#### Scenario: statement_timeout enforced per connection

- **WHEN** `PG_STATEMENT_TIMEOUT_MS=200` and a query like
  `SELECT pg_sleep(2)` is issued through the pool
- **THEN** the query rejects with a PostgreSQL `statement_timeout` error
  (`57014` / `query_canceled`) before 1 second has elapsed

#### Scenario: application_name visible to PostgreSQL

- **WHEN** the application is connected and a separate session queries
  `SELECT application_name FROM pg_stat_activity WHERE pid = ...` for one
  of the app's connection pids
- **THEN** the returned `application_name` equals the configured value
  (default `tree-forum`)

#### Scenario: Invalid env values fall back to defaults

- **WHEN** the application starts with `PG_POOL_MAX=not-a-number`
- **THEN** the constructed pool has `max=20` (the default), and the
  process does NOT crash on startup

