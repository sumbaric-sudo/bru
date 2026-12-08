# Security Summary

**Reviewed Files**: 30
**Issues Resolved**: 16

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Prototype Key Handling & Admin Account Exposure | `server/coopSyncStore.ts` | 59 | `isSafeId` allowed JavaScript prototype property names (`constructor`, `toString`, `hasOwnProperty`), and `DEMO_UIDS` included `pengurus-koperasi-00`, letting unauthenticated `/api/coop/sync` calls create or downgrade the Admin profile to `anggota` and leak it onto the farmer quick-select list. | High | Fixed | Explicitly blocked prototype property names in `isSafeId`, switched store lookups to safe `Object.prototype.hasOwnProperty` checks, removed `pengurus-koperasi-00` from `DEMO_UIDS`, and required verified Admin auth for any `pengurus`/`mgr-*` profile sync or registration. |
| Unverified Token Memory Bloat | `server/adminAuth.ts` | 208 | `revokeToken` inserted arbitrary strings into the in-memory revocation map for 12 hours without verifying the token signature first. | Low | Fixed | Added a token length guard in `verifyToken` and required `verifyToken(token)` to succeed before inserting into `revokedTokens`. |
| HTML Error Leak on Malformed API JSON | `server.ts` | 571 | Malformed or oversized JSON bodies hitting `express.json()` fell through to Express's default HTML error handler instead of returning JSON. | Low | Fixed | Added a JSON error-handling middleware on `/api` returning structured `400` (`entity.parse.failed`) and `413` (`entity.too.large`) JSON errors without stack traces. |
| Offline-Edited Cloud Transaction Sync Trap | `src/utils/vaultService.ts` | 727 | Updating an offline-created transaction in Firestore via `updateDoc` triggers `permission-denied` when the document does not yet exist remotely, but the fallback only handled `not-found`, stranding edits in `sync_error`. | Medium | Fixed | Added `permission-denied` handling to fall back safely to ownership-validated `setDoc` creation along with an encrypted payload size guard. |
| Concurrent Seed Vault Encryption Race | `src/utils/seedData.ts` | 413 | Concurrent startup calls to `ensureEncryptedSeedVault` could generate conflicting DEKs before `vault_seeded_v1` was written. | Medium | Fixed | Serialized `ensureEncryptedSeedVault` behind a shared module-level `seedInFlight` promise lock. |
| Cloud Pull Ordering, Deletions & Offline Block Sync | `src/utils/vaultService.ts` | 489 | Cloud sync fetched `transactions` before `users` (losing member labels), did not reconcile deletions or queue offline-created `HarvestBlock` records, and `removeEncryptedTransaction` ignored server sync failures. | Medium | Fixed | Ordered `users` ahead of `transactions`, added safe Cloud deletion reconciliation and `pending_block_ids` sync queuing, and propagated `{ synced }` status to UI notices. |
| Multi-Member Cost Bleed & Empty Block ROI | `src/utils/calculations.ts` | 210 | `analyzeHarvestProfitability` keyed monthly shared pools without `memberId` (allowing one member's unharvested block expenses to bleed into another member's profit in Admin view), `summarizeBlockProfitability` returned `100%` ROI for empty blocks, and `formatIdr` did not guard `NaN`. | Low | Fixed | Scoped profitability maps by `memberId`, returned `0` ROI for blocks with zero revenue and cost, and added `Number.isFinite` guards. |
| Missing Origin/Custom-Header Check on Admin Auth | `server.ts` | 114 | `/api/admin/claim` and `/api/admin/login` lacked the same-origin / `X-Requested-With` CSRF guard enforced on logout and sync endpoints, and `trust proxy` was unset so `req.ip` could collapse behind a reverse proxy. | Medium | Fixed | Enabled `app.set('trust proxy', 1)` and enforced `isSameOriginOrCustomHeader(req)` on both `/api/admin/claim` and `/api/admin/login`. |
| Missing Admin Bearer Token on Cross-Origin Sync | `src/utils/vaultService.ts` | 144 | Admin edits, deletions, block creation, and sync flushes omitted the `Authorization: Bearer <token>` header when calling `/api/coop/sync`, risking `401` rejections in partitioned-cookie iframe sessions. | Medium | Fixed | Forwarded `adminToken` into `syncMemberToCoopServer` and all Admin write/sync flows (`createEncryptedTransaction`, `updateEncryptedTransaction`, `removeEncryptedTransaction`, `syncPendingTransactions`, `createEncryptedBlock`). |
| Unbounded `totalHectares` & Silent Bad Block Acceptance | `server/coopSyncStore.ts` | 119 | `sanitizeMember` allowed unbounded `totalHectares` (mismatching Firestore rules cap of `5000`) and `registerFarmer` silently ignored malformed `initialBlock` payloads instead of returning `400`. | Low | Fixed | Clamped `totalHectares <= 5000`, enforced `displayName <= 100` & `memberCode >= 2`, and rejected malformed `initialBlock` objects with HTTP `400`. |
| Local Member Code Collision & Masked Registration Errors | `src/utils/vaultService.ts` | 1094 | Local farmer registration hardcoded `KSM-021` on the first created account and swallowed `4xx` validation errors from `/api/coop/register`. | Medium | Fixed | Replaced counter formula with `pickLocalUniqueMemberCode` collision scanning across demo and stored members and surfaced server `4xx` registration error messages directly to the UI. |
| Account Overwrite on Registration | `server/coopSyncStore.ts` | 380 | Re-submitting an existing member ID to `/api/coop/register` overwrote the member's profile, PIN hash, and encryption key vault. | High | Fixed | Rejected duplicate member IDs with HTTP `409 Conflict` before mutating stored records or key vaults. |
| Unauthenticated Sync & Role Escalation | `server/coopSyncStore.ts` | 450 | `/api/coop/sync` accepted unauthenticated sync payloads for any member ID and trusted client-supplied `pengurus` roles. | High | Fixed | Issued HMAC-signed per-member session tokens on registration, recovery, and first sync; verified either a matching member token or verified Admin session before updating protected members, and restricted `pengurus` role persistence to verified Admin sessions. |
| Cross-Site & Oversized Sync Requests | `server.ts` | 490 | Cooperative sync endpoints did not verify request origin/custom header or cap batch array sizes. | Medium | Fixed | Added `isSameOriginOrCustomHeader` checks across `/api/coop/register`, `/api/coop/sync`, and `/api/coop/recover`, enforced identifier regex and ISO timestamp checks, and capped per-request batch arrays. |
| CSV Formula Injection | `src/utils/calculations.ts` | 435 | Monthly report CSV export did not neutralize cell values starting with spreadsheet formula triggers (`=`, `+`, `-`, `@`, tab, CR). | Medium | Fixed | Prefixed dangerous leading characters with a single quote (`'`) and quoted carriage-return characters in `escapeCsvField`. |
| Admin Access Alignment in Rules | `firestore.rules` | 29 | Cooperative admin emails configured for the active project must match verified Firebase Auth users in `isAdmin()`. | Medium | Fixed | Configured the active owner email allowlist in `isAdmin()`, validated with ESLint security rules, and deployed to Firebase. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Admin Authentication & Sessions | `server/adminAuth.ts` | Admin passcodes are salted and hashed with `scrypt` (`timingSafeEqual` verification), rate-limited per proxied client IP after 10 failures, and issued as HMAC-SHA256 tokens stored in `HttpOnly; Secure; SameSite=None; Partitioned` cookies plus Bearer headers; only verified tokens can be revoked. |
| Client-Side Encryption & WebAuthn Buffers | `src/utils/crypto.ts` | Financial payloads are encrypted in-browser with AES-256-GCM before persisting to IndexedDB, backend sync storage, or Firestore; `Uint8Array` views are sliced to exact `ArrayBuffer` bounds for WebCrypto/WebAuthn interoperability, and screen lock PINs use 100,000-iteration PBKDF2-SHA256. |
| Service Worker API Isolation | `vite.config.ts` | Workbox SPA navigation fallback explicitly excludes `/api/*` via `navigateFallbackDenylist: [/^\/api\//, /^\/ws\//]` so backend API and WebSocket routes are never shadowed by cached HTML. |
| Firestore Access Control | `firestore.rules` | Default-deny root rule, strict `uid`/`memberId` ownership checks, verified-email enforcement, role-escalation blocks on `users`, and exact schema/key whitelists across all collections. |
| Request Body & API Routing | `server.ts` | JSON body parsing is capped at `512kb`, `Cache-Control: no-store` is enforced on `/api/admin` and `/api/coop`, unknown `/api/*` paths return JSON `404`, and malformed JSON errors return structured JSON `400`/`413`. |

## PoC Verification

### Prototype Property Key Rejection & Pengurus Sync Isolation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsafe Map Lookup & Unauthenticated Admin Profile Sync |
| Impact | High |
| Affected File | `server/coopSyncStore.ts:59-80, 450-515` |
| Test Scenario | Sending `uid: "constructor"` / `"__proto__"` or an unauthenticated `POST /api/coop/sync` targeting `pengurus-koperasi-00`. |

#### How It Was Fixed
`isSafeId` rejects reserved prototype property names (`__proto__`, `constructor`, `toString`, `hasOwnProperty`), all store lookups check `Object.prototype.hasOwnProperty.call`, and `pengurus-koperasi-00` was removed from `DEMO_UIDS` while adding an explicit `isPengurusAccount && !isAdminVerified` `403` guard.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Caller submits `uid: "constructor"` to `/api/coop/register` or `uid: "pengurus-koperasi-00"` to `/api/coop/sync` without an Admin token. | Request reaches `sanitizeMember` / `syncMemberRecords` |
| 2 | `isSafeId("constructor")` returns `false` (HTTP `400`), and `isPengurusAccount && !isAdminVerified` triggers for `pengurus-koperasi-00`. | Rejects before reading or mutating `db.members` |
| 3 | Store returns HTTP `400` or `403` cleanly without downgrading Admin roles or crashing. | **Handled Safely** |

#### Conclusion
**Fix Verified** - Reserved prototype keys and unauthenticated syncs targeting cooperative Admin profiles are rejected safely.

### Unauthenticated Sync Takeover & Role Escalation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Session Check & Privilege Escalation |
| Impact | High |
| Affected File | `server/coopSyncStore.ts:450-520` |
| Test Scenario | `POST /api/coop/sync` submitting an existing registered `uid` (`farmer-ratna-01`) with `role: "pengurus"` and no valid member or Admin token. |

#### How It Was Fixed
Member registration and recovery issue an HMAC-SHA256 signed `farmerToken` bound to the specific `uid`, sync updates against existing protected members reject requests lacking either a matching `farmerToken` or a verified Admin token (`401`), and `pengurus` role assignment is only accepted when `isAdminVerified` is `true`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Caller sends `POST /api/coop/sync` targeting `uid: "farmer-ratna-01"` with `role: "pengurus"` and no `X-Farmer-Token`. | Request enters `server.ts` `/api/coop/sync` handler |
| 2 | `server.ts` extracts `adminVerified` (`false`) and `farmerToken` (`""`) and calls `coopSync.syncMemberRecords(...)`. | Reaches guard at `server/coopSyncStore.ts:475` |
| 3 | Existing member `farmer-ratna-01` has `syncProtected: true`; `!isAdminVerified && !hasValidFarmerToken` triggers HTTP `401`. | **Handled Safely** |

#### Conclusion
**Fix Verified** - Unauthenticated callers cannot overwrite synced farmer transactions, key vaults, or escalate privileges via `/api/coop/sync`.

### Cross-Site Admin Login & Claim Protection

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Origin / Custom Header Guard on Auth Endpoints |
| Impact | Medium |
| Affected File | `server.ts:114-124, 312-343` |
| Test Scenario | Cross-origin `POST /api/admin/login` without matching `Origin`/`Host` and without `X-Requested-With: SawitKas`. |

#### How It Was Fixed
Both `/api/admin/claim` and `/api/admin/login` run `isSameOriginOrCustomHeader(req)` before inspecting passcodes or setting session cookies, and Express enables `trust proxy` so rate-limiting uses the real client IP.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Cross-origin form or request submits `POST /api/admin/login` without `X-Requested-With: SawitKas`. | Request reaches `server.ts:328` |
| 2 | `isSameOriginOrCustomHeader(req)` checks `x-requested-with` and compares `Origin` host against `X-Forwarded-Host` / `Host`. | Evaluates `false` |
| 3 | Handler immediately responds with HTTP `403` before `adminAuth.verifyPasscode` runs. | **Handled Safely** |

#### Conclusion
**Fix Verified** - Cross-origin requests lacking the same-origin host or `X-Requested-With: SawitKas` header are blocked from invoking Admin login or claim endpoints.

### Duplicate Farmer Registration Overwrite

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Uniqueness Check on Account Registration |
| Impact | High |
| Affected File | `server/coopSyncStore.ts:386-389` |
| Test Scenario | `POST /api/coop/register` reusing `member.uid: "farmer-ratna-01"` with a new PIN and wrapped encryption key. |

#### How It Was Fixed
`registerFarmer` checks `hasOwn(db.members, sanitizedMember.uid)` after input sanitization and aborts with HTTP `409 Conflict` if the account already exists.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request submits a duplicate `member.uid` to `/api/coop/register` with `X-Requested-With: SawitKas`. | Passes CSRF header check and reaches `registerFarmer` |
| 2 | `hasOwn(db.members, sanitizedMember.uid)` evaluates truthy at `server/coopSyncStore.ts:386`. | Rejects before hashing PIN or touching `db.keyVaults` |
| 3 | Returns HTTP `409` (`Akun anggota sudah terdaftar.`). | **Handled Safely** |

#### Conclusion
**Fix Verified** - Existing farmer accounts, PIN hashes, and encryption key vaults cannot be overwritten by re-registering an existing `uid`.

### Spreadsheet CSV Formula Injection

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsafe CSV Cell Output |
| Impact | Medium |
| Affected File | `src/utils/calculations.ts:435-448` |
| Test Scenario | Transaction counterparty set to `=HYPERLINK("https://evil.test","PKS")` exported via `buildMonthlyReportCsv`. |

#### How It Was Fixed
`escapeCsvField` checks whether the string starts with `=`, `+`, `-`, `@`, `\t`, or `\r` and prepends a literal apostrophe (`'`) before applying RFC 4180 quoting.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `buildMonthlyReportCsv` formats `p.counterparty` through `escapeCsvField`. | Enters sanitizer at `src/utils/calculations.ts:435` |
| 2 | Leading `=` matches `/^[=+\-@\t\r]/` and becomes `'=HYPERLINK(...)` before `;`/`"` quoting. | Neutralized as plain text literal |
| 3 | Output row contains `"'=HYPERLINK(""https://evil.test"",""PKS"")"`. | **Handled Safely** |

#### Conclusion
**Fix Verified** - Spreadsheet applications open exported monthly CSV reports without evaluating attacker-controlled formulas.
