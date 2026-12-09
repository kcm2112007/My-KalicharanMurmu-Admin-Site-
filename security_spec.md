# Firestore Security Specification (Phase 0)

## Data Invariants
1. Public readers may only read sanitized documents in `site_public/{docKey}`, projects where `published == true`, memories where `status == 'published'`, and journal entries where `status == 'published'`.
2. Any query on `projects`, `memories`, or `journal` that does not statically filter for published visibility (`published == true` or `status == 'published'`) must be rejected for unauthenticated or non-admin callers.
3. Only the verified administrator (`email_verified == true` and allowlisted Google admin email, OR `firebase.sign_in_provider == 'phone'` with verified `phone_number == '+917001499325'`, OR `admins/{uid}` record) can create, update, delete, or list drafts/private documents.
4. `authorId` / `updatedBy` / `actorUid` must always equal `request.auth.uid`, and `createdAt` is immutable once created (`request.time` enforced on `create` and `updatedAt == request.time` on `update`).
5. Every string and list has explicit upper size bounds to prevent storage abuse and shadow-field writes (`hasOnly` + `affectedKeys().hasOnly`).

## Dirty Dozen Adversarial Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated `GET /projects/draft-1` where `published == false` -> Denied.
2. Unauthenticated `LIST /memories` without `where('status', '==', 'published')` -> Denied.
3. Authenticated non-admin Google user (`evil@gmail.com`) attempting `CREATE /journal/hack` -> Denied.
4. Spoofed admin email with `email_verified: false` attempting `UPDATE /site_public/profile` -> Denied.
5. Authenticated user with an unauthorized phone number (`+919999999999`) attempting `GET /admin_private/workspace` -> Denied.
6. Authenticated user attempting self-elevation `CREATE /admins/{uid}` -> Denied.
7. Non-admin reading `GET /admin_audit/log-1` or `GET /admin_private/security` -> Denied.
8. Admin payload with shadow field (`isSuperAdmin: true`) on `CREATE /projects/p1` -> Denied by `hasOnly(...)`.
9. Oversized 10KB document ID on `CREATE /memories/<10kb>` -> Denied by `isValidId()`.
10. Client-spoofed `createdAt` or modified immutable `createdAt` on `UPDATE /journal/j1` -> Denied by `request.time` & immutability check.
11. Unbounded array (`tags` length 100 or non-string `tags[0]: 123`) on `CREATE /memories/m1` -> Denied by array guard.
12. Unauthenticated `DELETE /projects/p1` or cross-author `authorId` spoofing -> Denied.
