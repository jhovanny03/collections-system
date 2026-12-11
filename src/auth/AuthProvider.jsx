// src/auth/AuthProvider.jsx
// Signed-in user = Firebase Auth account + users/{uid} profile (role, name).
// Permission helpers come from ./permissions so every page uses the same rules.
import React, { createContext, useEffect, useMemo, useState, useCallback } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { authService, isFirmEmail } from "../services/authService";
import { auth, db, IS_LOCAL_DEMO } from "../firebase";
import { demoSignIn } from "../dev/localDemo";
import { collection, doc, getDoc, onSnapshot, setDoc, serverTimestamp } from "firebase/firestore";
import {
  BYPASS_EMAIL,
  roleOf,
  displayNameOf,
  isMaster as isMasterFn,
  isAdmin as isAdminFn,
  isEditor as isEditorFn,
  isBasic as isBasicFn,
  isEditorOrHigher as isEditorOrHigherFn,
  isLeadOrHigher as isLeadOrHigherFn,
  canManageUsers as canManageUsersFn,
  canSee as canSeeFn,
  canEdit as canEditFn,
  roleLabel as roleLabelFn,
} from "./permissions";
import { setActor } from "./actor";

const AuthContext = createContext({
  user: null,
  loading: true,
  disabledNotice: false,
  register: async () => {},
  login: async () => {},
  logout: async () => {},
  isMaster: () => false,
  isAdmin: () => false,
  isEditor: () => false,
  isBasic: () => true,
  isEditorOrHigher: () => false,
  isLeadOrHigher: () => false,
  canManageUsers: () => false,
  canSee: () => false,
  canEdit: () => false,
  roleLabel: (id) => id,
  roles: {},
});

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  // Set when a disabled account tries to sign in (shown on the login page).
  const [disabledNotice, setDisabledNotice] = useState(false);
  // Set when a non-firm account is signed in (any sign-in method): it is signed out.
  const [domainNotice, setDomainNotice] = useState(false);
  // Roles made or changed on Users & roles (roles/{id}), live: a change applies at once.
  const [roles, setRoles] = useState({});
  const signedIn = !!(user && user.uid);
  useEffect(() => {
    if (!signedIn) return setRoles({});
    return onSnapshot(
      collection(db, "roles"),
      (snap) => setRoles(Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]))),
      () => setRoles({})
    );
  }, [signedIn]);

  const register = useCallback((email, password) => authService.register(email, password), []);
  const login = useCallback((email, password) => {
    setDisabledNotice(false);
    return authService.login(email, password);
  }, []);
  const logout = useCallback(() => authService.logout(), []);
  const loginWithGoogle = useCallback(() => {
    setDisabledNotice(false);
    setDomainNotice(false);
    return authService.loginWithGoogle();
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      // Local demo: sign in as the demo person by ourselves (no Google, emulator only).
      if (IS_LOCAL_DEMO) {
        try {
          if (await demoSignIn(firebaseUser?.email || "")) return; // this runs again once signed in
        } catch (e) {
          console.error("Local demo sign-in failed. Are the emulators running and seeded (npm run demo:seed)?", e);
          setUser(null);
          setLoading(false);
          return;
        }
      }
      try {
        if (!firebaseUser) {
          setActor(null);
          setUser(null);
          return;
        }
        const email = (firebaseUser.email || "").toLowerCase();
        // Firm accounts only: any other account (an old email/password login, a personal
        // Google account) is signed out before anything is read or created for it.
        if (!isFirmEmail(email)) {
          setDomainNotice(true);
          setActor(null);
          setUser(null);
          await authService.logout();
          return;
        }
        const isOwner = email === BYPASS_EMAIL.toLowerCase();
        const profileRef = doc(db, "users", firebaseUser.uid);
        const profileSnap = await getDoc(profileRef);

        let profileData;
        if (profileSnap.exists()) {
          profileData = profileSnap.data() || {};
          if (!profileData.role) {
            const defaultRole = isOwner ? "master" : "basic";
            await setDoc(profileRef, { role: defaultRole }, { merge: true });
            profileData.role = defaultRole;
          }
        } else {
          profileData = { email, role: isOwner ? "master" : "basic", firstName: "", lastName: "", createdAt: serverTimestamp() };
          await setDoc(profileRef, profileData);
        }

        // A disabled account cannot use the app (the owner can never be locked out).
        if (profileData.disabled === true && !isOwner) {
          setDisabledNotice(true);
          setUser(null);
          await authService.logout();
          return;
        }

        // The sign-in account's uid and email win over anything stored on the profile.
        const merged = { displayName: firebaseUser.displayName || "", ...profileData, uid: firebaseUser.uid, email };
        const full = { ...merged, role: roleOf(merged), name: displayNameOf(merged) };
        setActor(full);
        setUser(full);
      } catch (e) {
        console.error("Could not load the user profile:", e);
        setUser({ uid: firebaseUser?.uid, email: (firebaseUser?.email || "").toLowerCase(), role: "basic" });
      } finally {
        setLoading(false);
      }
    });
    return unsubscribe;
  }, []);

  const value = useMemo(
    () => ({
      user,
      loading,
      disabledNotice,
      domainNotice,
      register,
      login,
      logout,
      loginWithGoogle,
      isMaster: () => isMasterFn(user),
      isAdmin: () => isAdminFn(user),
      isEditor: () => isEditorFn(user),
      isBasic: () => isBasicFn(user),
      isEditorOrHigher: () => isEditorOrHigherFn(user, roles),
      isLeadOrHigher: () => isLeadOrHigherFn(user, roles),
      canManageUsers: () => canManageUsersFn(user, roles),
      // Section access (src/auth/sections.js): "clients", "followups", "terminations"...
      canSee: (section) => canSeeFn(user, section, roles),
      canEdit: (section) => canEditFn(user, section, roles),
      roleLabel: (id) => roleLabelFn(id, roles),
      roles,
    }),
    [user, loading, disabledNotice, domainNotice, register, login, logout, loginWithGoogle, roles]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export default AuthContext;
