
# StockRoom Inventory

StockRoom is an inventory management application.

## Technology Stack

- Frontend: React 18 and TypeScript
- Backend: Node.js 22, Express.js and TypeScript
- Database: PostgreSQL 16
- Cache: Redis 7
- Infrastructure: Docker Compose

## Project Structure

- `client/` - Frontend application
- `server/` - Backend application
- `compose.yaml` - PostgreSQL and Redis configuration
- `README.md` - Project documentation

## Prerequisites

- Node.js 22
- npm
- Git
- Docker Desktop

## Running the Backend

From the repository root, run:

```powershell
cd server
npm.cmd install
npm.cmd run dev
```

Open http://localhost:4000/api/health.

Expected response:

```json
{"status":"ok"}
```

## Running the Frontend

Open a separate terminal from the repository root:

```powershell
cd client
npm install
npm run dev
```

Open http://localhost:5173 or the URL displayed in the terminal.

## Running PostgreSQL and Redis

Start Docker Desktop and run the following commands from the repository root:

```powershell
docker compose up -d
docker compose ps
```

### Verify PostgreSQL

```powershell
docker compose exec postgres pg_isready -U stockroom -d stockroom_db
```

Expected output: accepting connections.

### Verify Redis

```powershell
docker compose exec redis redis-cli ping
```

Expected output: PONG.

## Service Ports

| Service | Port |
|---------|------|
| Frontend | 5173 (default) |
| Backend | 4000 |
| PostgreSQL | 5432 |
| Redis | 6379 |

## Build Verification

Run `npm run build` separately inside the client and server directories.

## Stop Docker Containers

```powershell
docker compose down
```

## Project Status

Week 1 - Initial project setup.

- [x] GitHub repository setup
- [x] Node.js 22 and TypeScript skeleton
- [x] React 18 and TypeScript skeleton
- [x] Docker Compose configuration
- [x] PostgreSQL connection verification
- [x] Redis connection verification
- [x] Frontend build verification
- [x] Backend build verification

## Week 2 - Prisma Database Schema

### Database Models

- Company - Company information
- Site - Company-specific sites
- Location - Storage locations within sites
- StaffRole - Company-specific staff roles
- ItemVariant - Company-specific inventory items

### Prisma Setup

Start Docker Desktop and run from the repository root:

```powershell
docker compose up -d
cd server
npm ci
```

Copy the environment template:

```powershell
Copy-Item .env.example .env
```

Update DATABASE_URL in .env with the local database
credentials. Do not overwrite an existing configured .env.

### Apply Database Migrations

```powershell
npm run prisma:deploy
```

### Generate Prisma Client

```powershell
npm run prisma:generate
```

### Check Migration Status

```powershell
npm run prisma:status
```

### Verify Database Tables

```powershell
docker compose exec postgres psql -U stockroom -d stockroom_db -c "\dt"
```

### Company-Level Item Code Uniqueness

Item variants use a composite unique constraint:

    @@unique([companyId, code])

- Duplicate item codes within one company are rejected.
- Identical item codes across different companies are allowed.

### Acceptance Testing

- [x] Companies table created
- [x] Sites table created
- [x] Locations table created
- [x] Staff roles table created
- [x] Item variants table created
- [x] Same-company duplicate item code rejected
- [x] Different-company identical item code accepted
- [x] Temporary test data rolled back
- [x] TypeScript build passed

### Known Security Issues

Prisma 6.19.3 currently reports four high-severity
dependency vulnerabilities involving deepmerge-ts
and effect.

The suggested fix requires a major Prisma upgrade.
Compatibility testing and mentor review are pending.

### Data Protection

Environment credentials, generated Prisma files,
confidential client spreadsheets and import reports
must not be committed to GitHub.
## Automated Schema Tests and CI

Automated schema tests verify:

- Item code uniqueness within a company.
- Reuse of item codes across different companies.
- Employee code uniqueness within a company.
- Multiple site assignments for staff.
- Rejection of duplicate and cross-company staff site assignments.

All three automated tests passed locally.

GitHub Actions is configured to validate the Prisma schema, generate Prisma Client, apply migrations to an isolated PostgreSQL database, build the frontend and backend, and run automated tests.

## Security Audit Update — 22 December 2026

- Frontend: 0 vulnerabilities.
- Backend `npm audit`: 4 high-severity vulnerabilities.
- Backend `npm audit --omit=dev`: 4 high-severity vulnerabilities.
- Affected dependencies: `deepmerge-ts` and `effect`, through Prisma's dependency chain.

The suggested forced upgrade to Prisma 7.10.1 introduces breaking changes. Prisma 6.19.3 is retained pending mentor review and an approved remediation plan.

## Pending Integration

- Client-specific unit conversion tests remain pending confirmation of conversion factors.
- Existing staff records, if present, require an employee-code backfill before applying the new migration.
## Unit Conversion History and Database Constraints

- Only one active conversion is allowed per company, item variant and directed unit pair.
- When a conversion factor changes, the intended approach is to deactivate the previous conversion and insert the new conversion within the same database transaction.
- Historical conversion records must be preserved.
- The partial unique index and database CHECK constraints are maintained through SQL migrations.
- Use `prisma migrate deploy` to apply committed migrations. Do not use `prisma db push` as a replacement for migrations because it does not guarantee preservation of custom SQL constraints.
- The conversion update transaction must be enforced when the conversion update API is implemented.

## Week 3 - Purchase Order Receiving

Create a purchase order with one or more item lines:

```http
POST /api/purchase-orders
```

Each line records its ordered quantity and a unit that is either the item's base
unit or has an active approved conversion. Receive part of an order line with:

```http
POST /api/purchase-orders/{purchaseOrderId}/receipts
```

The receipt request includes `purchaseOrderLineId`, `locationId`, a positive
`quantity`, and an `idempotencyKey`. It uses the bearer token for company and
staff identity. Reuse the same key when retrying a request after a timeout. The
API records the receipt and a base-unit `RECEIPT` stock movement in one serializable
database transaction. It rejects a quantity above the remaining ordered amount.

Read the order and its remaining quantities with:

```http
GET /api/purchase-orders/{purchaseOrderId}
```

For example, receiving 3 of 5 units shows `receivedQuantity` 3 and `openQuantity` 2.

All purchase order endpoints require `Authorization: Bearer <accessToken>`.

## Staff Authentication

The API authenticates staff with a company ID, employee code and password. It
returns an eight-hour bearer token. Ledger and Receiving routes derive the
company and actor from the signed token, so request-body company and actor IDs
do not grant access to another company's data.

Set `JWT_SECRET` in `server/.env` to a random value of at least 32 bytes before
using login or ledger routes. Do not commit `.env` or share this secret.
Existing staff rows have no password until an administrator sets one:

```powershell
cd server
npm.cmd run staff:set-password -- <company-id> <employee-code>
```

The command asks for a password and stores only a scrypt hash. Password input
is visible in the terminal. Login is `POST /api/auth/login` with
`{ "companyId": "...", "employeeCode": "...", "password": "..." }`.
Send the returned token as `Authorization: Bearer <accessToken>`.

Opening-stock movements require a stable `idempotencyKey`. Importers should
derive it from the source file identity and row so retrying a load cannot add
opening stock twice. The database rejects unapproved conversions, negative
balances under concurrent writes, and any update or deletion of ledger rows.
