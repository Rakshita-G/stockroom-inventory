# StockRoom Inventory — Data Design

**Document status:** Final submission copy, pending mentor/client approval

**Scope:** Company-scoped core schema and append-only stock movement ledger

**Database:** PostgreSQL

**Figma spec:** [Open StockRoom Inventory — Data Design](https://www.figma.com/spec/4xtPalUthxwYF1GaQPPLCh)

## 1. Design goals

- Keep each company's sites, users, items, and stock separate.
- Make the movement ledger the source of truth for stock changes.
- Preserve the history of receipts, issues, transfers, counts, and corrections.
- Support the agreed rules for steel, cement, tiles, and inter-site transfers.

## 2. Main tables

| Table | Purpose |
| --- | --- |
| `companies` | One tenant/customer organization. |
| `sites` | Company-owned yards and showrooms. |
| `locations` | Optional stock areas within a site, such as a warehouse or rack. |
| `staff` | Company users and their site-level access/role. |
| `items` | Product master: code, name, category, brand, base unit, and applicable tracking rules. |
| `item_unit_conversions` | Approved alternate-to-base unit conversions for an item/brand where applicable. |
| `item_weight_standards` | Effective-dated standard steel weight per metre by brand and diameter, supplied by the client. |
| `tile_lots` | Tile receipt lot/shade and coverage per box; lots remain distinguishable. |
| `stock_movements` | Immutable ledger entries recording every stock increase, decrease, or transfer leg. |
| `movement_reversals` | Links a correcting movement to the original movement, preserving both records. |
| `approvals` | Approval records for actions that require authorization, including monthly rolling-margin write-offs. |

Every tenant-owned row carries `company_id`. Relationships between tenant-owned rows must match on `company_id`; the application also scopes every read and write to the authenticated user's company. Site-level access is checked separately. IDs should be stable primary keys; human-readable codes are unique within their company where required.

## 3. Stock movement ledger

`stock_movements` is append-only: application roles may insert and read entries, but may not update or delete them. A movement records at least:

| Field | Meaning |
| --- | --- |
| `id`, `company_id` | Movement identity and tenant. |
| `item_id`, `site_id`, `location_id` | What moved and the stock location affected. |
| `movement_type` | Receipt, issue, transfer dispatch, transfer receipt, count adjustment, regrade, or approved write-off. |
| `quantity`, `unit` | Entered amount and unit, retained as entered. |
| `base_quantity` | Normalized quantity in the item's base unit, at the precision set by the BRD. |
| `weight_kg` | Recorded/derived weight when relevant, with the calculation basis retained. |
| `tile_lot_id` | Required for tile stock so shade/lot and box coverage remain identifiable. |
| `transfer_id` | Connects the dispatch and receipt legs of a transfer. |
| `reverses_movement_id`, `reason` | Correction link and reason; never erase the original entry. |
| `reference`, `occurred_at`, `recorded_at`, `created_by` | Source document/reference, business time, system time, and actor. |

Each entry has a signed base quantity from the perspective of its location: positive adds stock; negative removes stock. For a transfer, create a negative dispatch leg from the source and a positive receipt leg at the destination. Until receipt is recorded, the dispatched balance is shown as **in transit**, not as available at the destination. Both legs are written in one database transaction when they are created together; a partial transfer remains in transit until the received quantity is posted, and a shortfall requires a reason as specified in the BRD.

An item's on-hand balance is calculated from its ledger entries (or from a rebuildable balance projection); the ledger is not edited to fix a balance. Correct an error by posting a linked reversal/correction with a reason and required approval.

## 4. Agreed business rules represented

- **Steel receipts:** Store weighbridge weight as the received quantity/weight evidence.
- **Steel issues by piece:** Derive weight from the approved standard weight per metre table for brand and diameter. Retain the standard-table version used for each calculation.
- **Rolling margin:** Record the monthly difference as a separate, approved write-off movement with reason `rolling margin`; retain approver and approval time. Do not change historical receipt or issue entries.
- **Transfers:** Godown items may transfer directly between showrooms. Steel and cement transfers must originate from a yard. Validate this rule when a transfer is requested and again when it is posted.
- **Tiles:** Track box quantities by receipt lot, recording coverage per box and shade/lot. Do not merge lots with different shades into an indistinguishable balance.
- **Data load:** Keep source row/reference and disposition so accepted, corrected, and rejected rows can be reported. Apply the client's row markings before deciding whether yard quantities are kilograms or bundles.

## 5. Integrity and implementation notes

- Use foreign keys for tenant-owned relationships and enforce same-company references, preferably with composite keys that include `company_id`.
- Use database transactions for multi-entry business actions such as transfers and receipt posting.
- Store who approved an action, when, and the approval reference; never treat a user's note alone as approval.
- Preserve the entered unit and value alongside normalized base quantity for auditability.
- Restrict ledger update/delete permissions at the database role level as well as in application code.
- Keep the standard steel table effective-dated so old movements remain reproducible after standards change.
- Add indexes for common balance queries: `(company_id, item_id, site_id, location_id, recorded_at)` and for transfer references.

## 6. Items to confirm before implementation

1. Confirm the exact steel standard table columns and effective date/version supplied by Mr. Lakshmi Narayanan.
2. Confirm who may approve rolling-margin write-offs and whether one approval covers the monthly total or individual items.
3. Apply Mr. Murugan's row-by-row yard quantity markings before mapping the source file; Ukkadam/kg and Kalapatti/bundles are only rough guidance.
4. Confirm the intended interpretation of `ALT_UOM` and `CONV` in the item master before importing ambiguous conversions.
5. Confirm whether Tamil labels are required in this release.

## 7. Approval

This document defines the proposed design for review. It does not record mentor/client approval.

---

**Prepared by:** HARE KRISHAN TRIPATHI
