# Security Specification & Payload-First TDD

## 1. Data Invariants
1. **Admin Authority**: Only verified users matching the bootstrapped admin email (`cusa53350@gmail.com`) or listed in `/admins/{uid}` with `email_verified == true` may create, update, or delete `/accessKeys`, `/liveState`, `/adminConfig`, or `/rounds`.
2. **No Key Enumeration**: Unauthenticated or non-admin users CANNOT list `/accessKeys`; they can only `get` a specific document if they already know the exact cryptographically random `keyId`.
3. **Admin Override Isolation**: `/adminConfig/override` (`forcedSize`, `forcedNumber`, `activeModeLabel`) is strictly readable and writable ONLY by verified admins.
4. **Immutable Audit & History**: `createdAt`, `createdByUid`, and `keyCode` on `/accessKeys` are immutable once created. Completed `/rounds` records are append-only (`update: false`).
5. **Temporal Integrity**: All `createdAt` and `updatedAt` timestamps must equal `request.time`.

## 2. Dirty Dozen Adversarial Payloads
1. Unauthenticated `list` query on `/accessKeys` -> `PERMISSION_DENIED`.
2. Unauthenticated `create` on `/accessKeys/FAKE-KEY-1234` -> `PERMISSION_DENIED`.
3. Non-admin authenticated user attempting `read` on `/adminConfig/override` -> `PERMISSION_DENIED`.
4. Non-admin authenticated user attempting `write` on `/liveState/current` -> `PERMISSION_DENIED`.
5. Admin email spoofed with `email_verified: false` attempting key creation -> `PERMISSION_DENIED`.
6. Admin attempting to inject a shadow field (`isSuperAdmin: true`) in `/accessKeys` -> `PERMISSION_DENIED`.
7. Admin attempting to tamper with `createdAt` using a backdated client timestamp -> `PERMISSION_DENIED`.
8. Admin attempting to change immutable `keyCode` or `createdByUid` during key update -> `PERMISSION_DENIED`.
9. Oversized `label` (>80 chars) or invalid `keyId` (>128 chars or special chars) -> `PERMISSION_DENIED`.
10. Out-of-range `nextNum` (e.g. `99`) or invalid `nextSize` (`"HUGE"`) in `/liveState/current` -> `PERMISSION_DENIED`.
11. Unauthenticated `delete` on `/rounds/{roundId}` -> `PERMISSION_DENIED`.
12. Non-admin attempting self-promotion by creating `/admins/{uid}` -> `PERMISSION_DENIED`.
