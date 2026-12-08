# Security Specification & Threat Model (SawitKas)

## 1. Data Invariants
1. A cooperative member (`anggota`) can read, list, create, update, and delete ONLY their own `transactions`, `harvestBlocks`, `keyVaults`, and `users/{uid}` documents (`memberId == request.auth.uid`).
2. A member (`anggota`) can NEVER read or list another member's `transactions`, `harvestBlocks`, `keyVaults`, or `users/{otherUid}` documents.
3. Cooperative managers (`pengurus`, verified via `/coopManagers/{request.auth.uid}` or verified admin email `pebriprasetia9@gmail.com` with `email_verified == true`) can read/list all cooperative member profiles, keyVaults, harvestBlocks, and transactions for transparent oversight, and manage `/coopManagers`.
4. A member CANNOT self-assign `role: "pengurus"` or `approvalStatus: "approved"` during profile creation or update—only `'anggota'` with `approvalStatus: 'pending'` is allowed on self-registration unless verified in `/coopManagers` or admin email.
5. All sensitive transaction inputs (weights, prices, amounts, vendor, notes) and block details MUST be wrapped in `encryptedPayload` (`alg: "AES-256-GCM"`, `iv`, `ciphertext`, `keyVersion`) with strict size bounds and map keys.
6. All `createdAt` and `updatedAt` timestamps MUST equal `request.time`, and `memberId`/`createdAt` are immutable after creation.

## 2. The "Dirty Dozen" Attack Payloads
1. **Self-Role Escalation**: Member sends `{ uid: auth.uid, role: "pengurus", ... }` to `/users/{auth.uid}` -> MUST BE DENIED.
2. **Shadow Field Injection**: Member creates transaction with extra key `{ ..., isApprovedByAdmin: true }` -> MUST BE DENIED by `hasOnly`.
3. **Cross-Member Read/List**: Member A queries `/transactions` where `memberId == "memberB"` or runs unbounded `list` -> MUST BE DENIED by `resource.data.memberId == request.auth.uid || isPengurus()`.
4. **Identity Spoofing on Create**: Member A sends transaction with `memberId: "memberB"` -> MUST BE DENIED by `incoming().memberId == request.auth.uid`.
5. **Unverified Email Spoofing**: Attacker with unverified email matching admin email attempts write -> MUST BE DENIED by `email_verified == true`.
6. **ID Poisoning**: Attacker writes to `/transactions/<2KB junk string>` or invalid chars `tx$1` -> MUST BE DENIED by `isValidId()`.
7. **Timestamp Forgery**: Attacker backdates `createdAt` on create -> MUST BE DENIED by `incoming().createdAt == request.time`.
8. **Immutable Field Tampering**: Attacker updates `memberId` or `createdAt` on existing transaction -> MUST BE DENIED.
9. **Payload Type / Size Exhaustion**: Attacker puts 1MB string into `encryptedPayload.ciphertext` or wrong type -> MUST BE DENIED by `.size() <= 16384`.
10. **PII Leakage**: Member B attempts `get` on `/users/memberA/private/info` -> MUST BE DENIED.
11. **Manager Registry Forgery**: Regular member attempts to add themselves to `/coopManagers/{uid}` -> MUST BE DENIED.
12. **Self-Approval Bypass**: Farmer creates/updates `/users/{uid}` setting `approvalStatus: "approved"` or creates transactions while `pending` -> MUST BE DENIED.
