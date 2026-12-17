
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
