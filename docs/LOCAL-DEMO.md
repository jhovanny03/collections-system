# Local demo (no sign-in, made-up data)

Try the app on your computer without signing in with Google and without touching real data.
The app talks to the Firebase emulators (local copies of sign-in and the database, with the
real `firestore.rules`), fills them with made-up clients and team members, and signs in by
itself. Nothing here can reach the live project (it uses the project id `demo-collections`).

Needs Java (already installed) and the Firebase CLI. Three terminals, from `collections-system`:

```powershell
npm run demo:emulators
```

```powershell
npm run demo:seed
```

```powershell
npm run demo
```

Then open http://localhost:3002. You are **Dana Lead** (team lead). To be someone else, use the
box in the bottom-right corner, or add `?as=` to any address:

| `?as=`     | Person      | Role         |
|------------|-------------|--------------|
| `lead`     | Dana Lead   | Team lead    |
| `billing`  | Bea Billing | Billing team |
| `billing2` | Ben Billing | Billing team |
| `viewer`   | Vic Viewer  | Viewer       |

`npm run demo:seed` again starts the demo data over. Stopping the emulators (Ctrl-C) throws
the data away.

Not in the demo: anything that runs on the server (saving a Case Setup, resolving a MyCase
Review item, sending letters, the MyCase sync). Those buttons fail with an error here. To make an
item leave its queue (and see its task close on its own), change it in the emulator, for
example set `needsPlan` to false on a `mycaseCases` document.

The normal `npm start` is unchanged: it still asks for your Google sign-in and uses the database
set in `.env.development.local`.
