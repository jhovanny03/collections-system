// src/dev/localDemo.js
// Local demo only (src/firebase.js IS_LOCAL_DEMO, docs/LOCAL-DEMO.md): made-up people the
// app signs in as automatically, in the Auth emulator. scripts/demo-seed.js creates them.
// Switch person with ?as=admin | lead | billing | billing2 | viewer (remembered in this browser).
import { signInWithEmailAndPassword, signOut } from "firebase/auth";
import { auth } from "../firebase";

export const DEMO_PASSWORD = "local-demo-only"; // emulator accounts only
export const DEMO_PEOPLE = {
  admin: { email: "demo.admin@rahmanlawpllc.com", label: "Ada Admin (admin)" },
  lead: { email: "demo.lead@rahmanlawpllc.com", label: "Dana Lead (team lead)" },
  billing: { email: "demo.billing@rahmanlawpllc.com", label: "Bea Billing (billing team)" },
  billing2: { email: "demo.billing2@rahmanlawpllc.com", label: "Ben Billing (billing team)" },
  viewer: { email: "demo.viewer@rahmanlawpllc.com", label: "Vic Viewer (viewer)" },
};
const KEY = "local_demo_person";

export function demoPerson() {
  const fromUrl = new URLSearchParams(window.location.search).get("as");
  if (fromUrl && DEMO_PEOPLE[fromUrl]) {
    try { localStorage.setItem(KEY, fromUrl); } catch {}
    return fromUrl;
  }
  try {
    const saved = localStorage.getItem(KEY);
    if (saved && DEMO_PEOPLE[saved]) return saved;
  } catch {}
  return "lead";
}

/** Sign in as the chosen demo person (signing out someone else first). */
export async function demoSignIn(currentEmail) {
  const want = DEMO_PEOPLE[demoPerson()];
  if (currentEmail && currentEmail.toLowerCase() === want.email) return false;
  if (currentEmail) await signOut(auth);
  await signInWithEmailAndPassword(auth, want.email, DEMO_PASSWORD);
  return true;
}
