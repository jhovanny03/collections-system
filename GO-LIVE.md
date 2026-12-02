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

### 4. ✅ Set the function secrets (Firebase): done 12/02/2026
All five secrets were stored by `collections-rebuild/set-function-secrets.ps1`. Only the
`.env.collectionsapp-7d351` file below is left, and it is created on go-live day: deploying
the functions with it switches them to `mycase-rebuild`.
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

### 5. ✅ Database security rules: tightened 12/02/2026
- Both databases had the same old rules. Any signed-in account could read and write
  everything, including its own `users/{uid}` role.
- New `firestore.rules`:
  - Only verified `@rahmanlawpllc.com` accounts get in, and disabled accounts get nothing.
  - Viewers read only, plus their own name, phone and photo.
  - The billing team and up write data.
  - Admins manage users; only the owner makes a master.
  - Nobody raises their own role.
- 17 emulator tests in `rules-tests/` (`npm test`), all passing.
- **Live on `mycase-rebuild` since 12/02**
  (`firebase deploy --only firestore:mycase-rebuild --project collectionsapp-7d351`).
  Checked in the local app as the owner: Home, Clients, a client page, Follow-ups and Users &
  roles all load, and saving a user works.
- `(default)` keeps the old rules until go-live day (step 7b below).

Original notes for this step:
- Firestore rules are set **per database**. In the Firebase console (Firestore → choose
  `mycase-rebuild` → Rules), make sure they match the rules on `(default)`.
- The local test app already reads `mycase-rebuild` with real sign-ins, so they are probably
  right. This check makes sure.
- No composite indexes are needed: neither database has any today.

### 6. ✅ Final catch-up script: `collections-rebuild/catchup.js` (built 12/01/2026)
- The rebuild started from a copy of the live data taken **11/12/2026**. The script brings over
  everything the team typed into the live app since then.
- It compares three versions of every record: the 11/12 copy, live now and the rebuild now.
  - What the team changed in live is copied.
  - What the rebuild changed on its own (MyCase payments, plans, tags, closures) is kept.
  - Where both changed the same thing, it doesn't guess: the record goes in the report as a
    "conflict".
- Notes and call logs are appended. New clients are added.
- Typed payments are copied only for hand-entered clients. MyCase clients already have them
  from MyCase.
- On a follow-up list, the team's status and notes win over the automatic RingCentral ones.
- It writes a backup of every record it changes, and only to `mycase-rebuild`.
- **Apply it only once, on go-live day,** while the team isn't typing. Dry runs can be repeated
  any time.
- **Dry run 12/01** (`node catchup.js --dry-run`, report in `catchup-report.csv`):

  | What | Count |
  |---|---|
  | Records to write | 968 |
  | New clients | 5 |
  | Clients with new notes / call logs | 233 |
  | Hand-entered clients with new typed payments | 170 |
  | November follow-up items updated with the team's notes | 202 |
  | Conflicts | 5 |

  The 5 conflicts are billing schedules typed in live for MyCase-plan clients: Santa Liranzo de
  Marte, Sanoat Tilanova, Usama Rehan, Blessing Abandoh and Wilder Morales. Billing re-enters
  them as plan adjustments after go-live.
- **Check** (`node catchup-check.js`): of 704 payments typed since 11/12 on MyCase clients,
  665 are in MyCase. The other 39 are listed in `catchup-typed-not-in-mycase.txt`; 13 are from
  12/01, probably not synced yet. Billing reviews whatever is still missing on go-live day.
- 11 clients the team worked on are on the live November follow-up list but not on the
  rebuild's (listed as "skipped" in the report).

### 7. ☐ Sign-off on the preview link: preview up 12/02/2026
**https://collectionsapp-7d351--golive-check-q6gykuqz.web.app** (expires 12/09/2026)
- Built for `mycase-rebuild`; the live link still serves the old build.
- The domain is already authorized for Google sign-in.
- Buttons that call server functions still go to the live (old) functions, because the new ones
  deploy on go-live day. Case Setup actions, inviting users and "Refresh figures" can fail or act
  on old data there. Notes, promises and follow-up statuses save straight to `mycase-rebuild`.

Original notes for this step:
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
| 2 | ☐ Final catch-up: dry run, read `catchup-report.csv`, then apply | `cd collections-rebuild` then `node catchup.js --dry-run`, then `node catchup.js` |
| 3 | ☐ Run one last local sync so every payment is in (it also refreshes the figures) | `$env:KEY_VAULT_NAME="unused-local-sync"; ..\MyCase-Integration\node_modules\.bin\tsx local-sync.ts` |
| 3b | ☐ Check typed payments against MyCase; give billing whatever is still missing | `node catchup-check.js` |
| 4 | ☐ Build the shared math | `node scripts/build-shared.js` |
| 5 | ☐ Deploy the functions (now pointed at `mycase-rebuild` by `functions/.env.collectionsapp-7d351`). Answer **Yes** when it asks to delete the 4 old functions (see the note below) | `$env:FUNCTIONS_DISCOVERY_TIMEOUT='120'; firebase deploy --only functions --project collectionsapp-7d351` |
| 6 | ☐ Build the app for `mycase-rebuild` | `$env:REACT_APP_FIRESTORE_DATABASE="mycase-rebuild"; npm run build` |
| 7 | ☐ Deploy the app to the live link | `firebase deploy --only hosting` |
| 7b | ☐ Put the tightened rules on `(default)` too, so the old database can't be used to get around them | add `{ "database": "(default)", "rules": "firestore.rules" }` to `firestore` in `firebase.json`, then `firebase deploy --only firestore --project collectionsapp-7d351` and check both in the console |
| 8 | ☐ Check (below) | |
| 9 | ☐ Tell the team they can work again | Message |

**Functions deploy, dry-run 12/02/2026** (`--dry-run`: passed):
- **Google services:** every one the functions need is already on.
- **Secrets:** the functions' service accounts were given access to all five.
- **Load time:** the code takes more than Firebase's default 10 seconds to load from OneDrive,
  so the deploy needs `FUNCTIONS_DISCOVERY_TIMEOUT=120`, as in step 5.
- **Old functions:** the live project has 5 functions. `generateFollowUpsCohort` is kept
  (updated). These 4 are not in the new code and the deploy will offer to delete them:
  - `inviteUserHttp`, `deleteUserHttp`: the old app's user admin, replaced by
    `inviteUser`/`deleteUser`
  - `generateResetLinkHttp`: email/password reset; sign-in is Google only now
  - `mycaseCallback`: the old MyCase login callback; MyCase now redirects to the Azure service
- **Hourly MyCase sync:** `importMyCasePayments` runs every 60 minutes and recalculates the
  figures at the end of each run. Home no longer has a Refresh button: it shows when MyCase
  last synced, with the exact time.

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
