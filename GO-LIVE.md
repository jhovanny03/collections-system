# Go-live: Collections on MyCase data

Switch the live Collections app (same link, Firebase project `collectionsapp-7d351`) from the
original `(default)` database to the rebuilt `mycase-rebuild` database, with MyCase payments
arriving every hour on their own.

The original `(default)` database is never changed. It stays as the fallback until we decide
otherwise.

Written 12/01/2026. ☐ = still to do.

---

## Before go-live day

These can be done any day before. None of them changes what the team sees today.

### 1. ☐ GitHub access
- `jhovanny03/collections-system` must accept pushes from this computer. Today the signed-in
  account `jhovannyops` gets a 403.
- Fix: add `jhovannyops` as a collaborator (repo Settings → Collaborators), or sign in as
  `jhovanny03` with `gh auth login`.
- Then push `mycase-rebuild-redesign` and merge it into the main branch. Everything deployed must
  be in GitHub first.
- Commit what's still local first: the Failed payments page and the other uncommitted changes.

### 2. ☐ Link the unlinked clients (billing)
- 65 open clients aren't linked to a MyCase case, so their payments never sync. 22 of them still
  owe a total of $99,200. The list is `collections-rebuild/hand-only-check.csv`.
- Billing links each one on **Case Setup → Link problems** (most have a suggested case).
- Daniel Easy, Karin Palacios and Nagender Singh Virk have no suggestion: search MyCase by hand.
- Check Curtis Cyrus: linked, but no MyCase payment since 11/14/2025, with $8,500 left.

### 3. ☐ Deploy the MyCase feed (Azure, `MyCase-Integration`)
- Push the two unpushed commits ("Add /feed…", "Feed: /feed/clients…") to
  `jhovannyops/MyCase-Integration`. That account has access.
- Create the Key Vault secret **`collections-feed-token`**: a long random value. Keep a copy
  for step 4.
- Deploy the service the same way it is deployed today.
- Check: a call to `https://<service>/feed/cases` with header `x-feed-token: <token>` returns
  cases, and a call without the header is refused.

### 4. ☐ Set the function secrets (Firebase)
Install the Firebase CLI if needed (`npm i -g firebase-tools`) and sign in (`firebase login`)
with an account that is an owner of `collectionsapp-7d351`.

```powershell
cd "C:\Users\Jhovanny Rojas\OneDrive\Escritorio\Claude Code\collections-system"
firebase use collectionsapp-7d351
firebase functions:secrets:set MYCASE_FEED_TOKEN      # the token from step 3
firebase functions:secrets:set RC_CLIENT_ID           # RingCentral, if not already set
firebase functions:secrets:set RC_CLIENT_SECRET
firebase functions:secrets:set RC_JWT
firebase functions:secrets:set ANTHROPIC_API_KEY      # briefing notes
```

Create `functions/.env.collectionsapp-7d351` (never commit it) with:
```
FIRESTORE_DATABASE=mycase-rebuild
MYCASE_FEED_URL=https://<service from step 3>
```

### 5. ☐ Check the database security rules
- Firestore rules are set **per database**. In the Firebase console (Firestore → choose
  `mycase-rebuild` → Rules), make sure they match the rules on `(default)`.
- The local test app already reads `mycase-rebuild` with real sign-ins, so they are probably
  right. This check makes sure.
- No composite indexes are needed: neither database has any today.

### 6. ☐ Final catch-up script (to build)
- The rebuild started from a copy of the live data taken **11/12/2026**.
- Anything the team typed into the live app since then isn't in `mycase-rebuild` yet: notes,
  call logs, promises, follow-up statuses, typed payments, new hand-entered clients, user
  roles.
- A script must copy those over on go-live day.
- **Not built yet.** Build it and dry-run it before go-live day.

### 7. ☐ Sign-off on the preview link
Build the app for `mycase-rebuild` and put it on a temporary preview link on the same site.
The live link doesn't change.

```powershell
$env:REACT_APP_FIRESTORE_DATABASE = "mycase-rebuild"
npm run build
firebase hosting:channel:deploy golive-check --expires 7d
```

You and Arleen click through it: Home, a few clients, Follow-ups, Reports, Case Setup.

---

## Go-live day

Pick a quiet time, for example early morning or after 6 PM, and tell the team the app will be
read-only for about 30 minutes.

| # | Step | Command / action |
|---|---|---|
| 1 | ☐ Tell the team: don't type anything in Collections until told | Message |
| 2 | ☐ Run the final catch-up (step 6) | its script |
| 3 | ☐ Run one last local sync so every payment is in | `cd collections-rebuild` then `$env:KEY_VAULT_NAME="unused-local-sync"; ..\MyCase-Integration\node_modules\.bin\tsx local-sync.ts` |
| 4 | ☐ Build the shared math | `node scripts/build-shared.js` |
| 5 | ☐ Deploy the functions (now pointed at `mycase-rebuild`) | `firebase deploy --only functions` |
| 6 | ☐ Build the app for `mycase-rebuild` | `$env:REACT_APP_FIRESTORE_DATABASE="mycase-rebuild"; npm run build` |
| 7 | ☐ Deploy the app to the live link | `firebase deploy --only hosting` |
| 8 | ☐ Check (below) | |
| 9 | ☐ Tell the team they can work again | Message |

Step 6 matters: without that setting, the build reads the old database. The orange
"rebuild" banner must **not** show on the live link. If it does, the local
`.env.development.local` leaked into the build.

### Checks right after
- Sign in on the live link. Home figures match what the preview showed.
- Open Ibrahim Doumbia: Monthly shows $500.
- Firebase console → Functions: `importMyCasePayments` runs at the next hour with no errors.
  After that, a payment made in MyCase shows on the client within the hour.
- Record a test note on one client, then delete it.

---

## If something goes wrong (rollback, ~5 minutes)

The old data is untouched, so going back means putting the old code back:

```powershell
git checkout <commit that is live today>
npm run build                              # no REACT_APP_FIRESTORE_DATABASE set
firebase deploy --only hosting
# remove FIRESTORE_DATABASE from functions/.env.collectionsapp-7d351, then:
firebase deploy --only functions
```

Or, for the app only: Firebase console → Hosting → release history → **Rollback** on the
previous release.

Anything typed in the new app after go-live would then need copying back by hand. So decide
on a rollback within the first hour or two.

---

## After go-live
- Turn off manual payment entry once billing is comfortable. Payments come from MyCase.
- Stop running the local sync (`local-sync.ts`); the hourly function does it now.
- Keep `(default)` untouched for a few months, then decide whether to archive it.
