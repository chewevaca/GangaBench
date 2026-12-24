# Security Specification — PrecioBench Firestore

## Data Invariants
1. Public catalog documents (`sync_meta`, `components`, `components/{id}/offers`) contain zero PII and are readable by any visitor.
2. Only a verified administrator (`request.auth.token.email == 'sergio.cantero.saiz@gmail.com' && request.auth.token.email_verified == true`, or a trusted `/admins/{uid}` marker) can create, update, or delete catalog documents and read/append `sync_logs`.
3. Every offer document under `/components/{componentId}/offers/{offerId}` must match its parent `componentId`, reference an existing parent component, and use an allowlisted Spanish store ID and `http(s)://` URL.
4. `sync_logs` entries are strictly immutable after creation.
5. All timestamps (`lastSyncedAt`, `updatedAt`, `createdAt`) must equal `request.time`.

## Dirty Dozen Adversarial Payloads
1. Unauthenticated `create` on `/components/cpu-test` -> DENIED (`isAdmin()` false).
2. Non-admin verified user `update` on `/components/cpu-test` -> DENIED (`isAdmin()` false).
3. Unverified email matching admin email `create` on `/components/cpu-test` -> DENIED (`email_verified == true` required).
4. Shadow ghost field `isVerified: true` on `/components/cpu-test` -> DENIED (`hasOnly(...)`).
5. Oversized document ID (`> 128` chars or invalid chars) on `/components/...` -> DENIED (`isValidId`).
6. Invalid `storeId: 'ebay'` on `/components/cpu-1/offers/o-1` -> DENIED (`isValidStoreId`).
7. XSS URL scheme `javascript:alert(1)` in offer `url` -> DENIED (`matches('^https?://.*')`).
8. Spoofed `updatedByUid` mismatching `request.auth.uid` -> DENIED.
9. Client-forged past timestamp on `updatedAt` -> DENIED (`== request.time`).
10. Orphan offer referencing non-existent `/components/missing/offers/o-1` -> DENIED (`exists(...)`).
11. Unbounded `specs` list (`> 6` elements) -> DENIED (`size() <= 6`).
12. Attempt to `update` or `delete` an entry in `/sync_logs/{logId}` -> DENIED (`allow update, delete: if false`).
