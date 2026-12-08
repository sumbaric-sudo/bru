# Security Summary

**Reviewed Files**: 26
**Issues Resolved**: 10

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Missing Origin/Custom-Header Check on Admin Auth | `server.ts` | 111 | `/api/admin/claim` and `/api/admin/login` lacked the same-origin / `X-Requested-With` CSRF guard enforced on logout and sync endpoints, and `trust proxy` was unset so `req.ip` could collapse behind a reverse proxy. | Medium | Fixed | Enabled `app.set('trust proxy', 1)` and enforced `isSameOriginOrCustomHeader(req)` on both `/api/admin/claim` and `/api/admin/login`. |
| Missing Admin Bearer Token on Cross-Origin Sync | `src/utils/vaultService.ts` | 126 | Admin edits, deletions, block creation, and sync flushes omitted the `Authorization: Bearer <token>` header when calling `/api/coop/sync`, risking `401` rejections in partitioned-cookie iframe sessions. | Medium | Fixed | Forwarded `adminToken` into `syncMemberToCoopServer` and all Admin write/sync flows (`createEncryptedTransaction`, `updateEncryptedTransaction`, `removeEncryptedTransaction`, `syncPendingTransactions`, `createEncryptedBlock`). |
| Unbounded `totalHectares` & Silent Bad Block Acceptance | `server/coopSyncStore.ts` | 116 | `sanitizeMember` allowed unbounded `totalHectares` (mismatching Firestore rules cap of `5000`) and `registerFarmer` silently ignored malformed `initialBlock` payloads instead of returning `400`. | Low | Fixed | Clamped `totalHectares <= 5000`, enforced `displayName <= 100` & `memberCode >= 2`, and rejected malformed `initialBlock` objects with HTTP `400`. |
| Local Member Code Collision & Masked Registration Errors | `src/utils/vaultService.ts` | 967 | Local farmer registration hardcoded `KSM-021` on the first created account (colliding when `KSM-021` already existed) and swallowed `4xx` validation errors from `/api/coop/register`. | Medium | Fixed | Replaced counter formula with `pickLocalUniqueMemberCode` collision scanning and surfaced server `4xx` registration error messages directly to the UI. |
| Account Overwrite on Registration | `server/coopSyncStore.ts` | 367 | Re-submitting an existing member ID to `/api/coop/register` overwrote the member's profile, PIN hash, and encryption key vault. | High | Fixed | Rejected duplicate member IDs with HTTP `409 Conflict` before mutating stored records or key vaults. |
| Unauthenticated Sync & Role Escalation | `server/coopSyncStore.ts` | 445 | `/api/coop/sync` accepted unauthenticated sync payloads for any member ID and trusted client-supplied `pengurus` roles. | High | Fixed | Issued HMAC-signed per-member session tokens on registration, recovery, and first sync; verified either a matching member token or verified Admin session before updating protected members, and forced least-privilege `anggota` role on client syncs. |
| Cross-Site & Oversized Sync Requests | `server.ts` | 165 | Cooperative sync endpoints did not verify request origin/custom header or cap batch array sizes. | Medium | Fixed | Added `isSameOriginOrCustomHeader` checks across `/api/coop/register`, `/api/coop/sync`, and `/api/coop/recover`, enforced identifier regex and ISO timestamp checks, and capped per-request batch arrays. |
| CSV Formula Injection | `src/utils/calculations.ts` | 394 | Monthly report CSV export did not neutralize cell values starting with spreadsheet formula triggers (`=`, `+`, `-`, `@`, tab, CR). | Medium | Fixed | Prefixed dangerous leading characters with a single quote (`'`) and quoted carriage-return characters in `escapeCsvField`. |
| Unbounded Security Maps & Non-Atomic Writes | `server/adminAuth.ts` | 31 | Revoked token sets and failed login/recovery rate-limit maps grew without pruning expired records, and sync JSON writes were non-atomic. | Low | Fixed | Tracked token expirations to prune expired entries automatically and switched sync store writes to temporary file + atomic rename (`fs.renameSync`). |
| Admin Access Alignment in Rules | `firestore.rules` | 31 | Cooperative admin email configured for runtime was missing from the Firestore rules admin allowlist. | Medium | Fixed | Added the runtime admin email alongside the primary admin email in `isAdmin()`, validated with ESLint security rules, and deployed to Firebase. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Admin Authentication & Sessions | `server/adminAuth.ts` | Admin passcodes are salted and hashed with `scrypt` (`timingSafeEqual` verification), rate-limited per proxied client IP after 10 failures, and issued as HMAC-SHA256 tokens stored in `HttpOnly; Secure; SameSite=None; Partitioned` cookies plus Bearer headers. |
| Client-Side Encryption & WebAuthn Buffers | `src/utils/crypto.ts` | Financial payloads are encrypted in-browser with AES-256-GCM before persisting to IndexedDB, backend sync storage, or Firestore; `Uint8Array` views are sliced to exact `ArrayBuffer` bounds for WebCrypto/WebAuthn interoperability, and screen lock PINs use 100,000-iteration PBKDF2-SHA256. |
| Service Worker API Isolation | `vite.config.ts` | Workbox SPA navigation fallback explicitly excludes `/api/*` via `navigateFallbackDenylist: [/^\/api\//]` so backend API routes are never shadowed by cached HTML. |
| Firestore Access Control | `firestore.rules` | Default-deny root rule, strict `uid`/`memberId` ownership checks, verified-email enforcement, role-escalation blocks on `users`, and exact schema/key whitelists across all collections. |
| Request Body & API Routing | `server.ts` | JSON body parsing is capped at `512kb`, `Cache-Control: no-store` is enforced on `/api/admin` and `/api/coop`, and unknown `/api/*` paths return structured JSON `404`. |

## PoC Verification

### Unauthenticated Sync Takeover & Role Escalation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Session Check & Privilege Escalation |
| Impact | High |
| Affected File | `server/coopSyncStore.ts:445-475` |
| Test Scenario | `POST /api/coop/sync` submitting an existing registered `uid` (`farmer-ratna-01`) with `role: "pengurus"` and no valid member or Admin token. |

#### How It Was Fixed
Member registration and recovery now issue an HMAC-SHA256 signed `farmerToken` bound to the specific `uid`, while sync updates against existing protected members reject requests lacking either a matching `farmerToken` or a verified Admin token (`401`). Client-supplied roles in `/api/coop/sync` can never escalate to `pengurus`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Attacker sends `POST /api/coop/sync` targeting `uid: "farmer-ratna-01"` with `role: "pengurus"` and no `X-Farmer-Token`. | Request enters `server.ts` `/api/coop/sync` handler |
| 2 | `server.ts` extracts `adminVerified` (`false`) and `farmerToken` (`""`) and calls `coopSync.syncMemberRecords(...)`. | Reaches guard at `server/coopSyncStore.ts:445` |
| 3 | Existing member `farmer-ratna-01` has `syncProtected: true`; `!isAdminVerified && !hasValidFarmerToken` triggers HTTP `401`. | **Handled Safely** |

#### Conclusion
**Fix Verified** - Unauthenticated callers can no longer overwrite synced farmer transactions, key vaults, or escalate privileges via `/api/coop/sync`.

### Cross-Site Admin Login & Claim Protection

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Origin / Custom Header Guard on Auth Endpoints |
| Impact | Medium |
| Affected File | `server.ts:111-142` |
| Test Scenario | Cross-origin `POST /api/admin/login` without matching `Origin`/`Host` and without `X-Requested-With: SawitKas`. |

#### How It Was Fixed
Both `/api/admin/claim` and `/api/admin/login` now run `isSameOriginOrCustomHeader(req)` before inspecting passcodes or setting session cookies, and Express enables `trust proxy` so rate-limiting uses the real client IP.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Cross-origin form or request submits `POST /api/admin/login` without `X-Requested-With: SawitKas`. | Request reaches `server.ts:128` |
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
| Affected File | `server/coopSyncStore.ts:367-369` |
| Test Scenario | `POST /api/coop/register` reusing `member.uid: "farmer-ratna-01"` with a new PIN and wrapped encryption key. |

#### How It Was Fixed
`registerFarmer` now checks `db.members[sanitizedMember.uid]` after input sanitization and immediately aborts with HTTP `409 Conflict` if the account already exists.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request submits a duplicate `member.uid` to `/api/coop/register` with `X-Requested-With: SawitKas`. | Passes CSRF header check and reaches `registerFarmer` |
| 2 | `db.members[sanitizedMember.uid]` evaluates truthy at `server/coopSyncStore.ts:367`. | Rejects before hashing PIN or touching `db.keyVaults` |
| 3 | Returns HTTP `409` (`Akun anggota sudah terdaftar.`). | **Handled Safely** |

#### Conclusion
**Fix Verified** - Existing farmer accounts, PIN hashes, and encryption key vaults cannot be overwritten by re-registering an existing `uid`.

### Spreadsheet CSV Formula Injection

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsafe CSV Cell Output |
| Impact | Medium |
| Affected File | `src/utils/calculations.ts:394-407` |
| Test Scenario | Transaction counterparty set to `=HYPERLINK("https://evil.test","PKS")` exported via `buildMonthlyReportCsv`. |

#### How It Was Fixed
`escapeCsvField` checks whether the string starts with `=`, `+`, `-`, `@`, `\t`, or `\r` and prepends a literal apostrophe (`'`) before applying RFC 4180 quoting.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `buildMonthlyReportCsv` formats `p.counterparty` through `escapeCsvField`. | Enters sanitizer at `src/utils/calculations.ts:394` |
| 2 | Leading `=` matches `/^[=+\-@\t\r]/` and becomes `'=HYPERLINK(...)` before `;`/`"` quoting. | Neutralized as plain text literal |
| 3 | Output row contains `"'=HYPERLINK(""https://evil.test"",""PKS"")"`. | **Handled Safely** |

#### Conclusion
**Fix Verified** - Spreadsheet applications open exported monthly CSV reports without evaluating attacker-controlled formulas.
