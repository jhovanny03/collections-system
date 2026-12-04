// src/tasks/TasksProvider.jsx
// Live task lists shared by the sidebar badge, My tasks, the queue pages and Team:
//   mine      open tasks assigned to the signed-in person (billing team and up)
//   teamOpen  every open task (billing team and up): items assigned to someone else leave
//             the queue lists, and leads see who has what (chips, assignment queue)
//   members   who can be assigned (billing team and up, not disabled), leads only
// While the app is open it also closes tasks whose item has left its queue: the person's
// own tasks, and for a lead everyone's. Checked when the list changes and every 5 minutes.
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { collection, getDocs, onSnapshot, query, where } from "firebase/firestore";
import db from "../firebase";
import { useAuth } from "../auth/useAuth";
import { useBook } from "../data/BookProvider";
import { displayNameOf, isEditorOrHigher as isEditorOrHigherFn } from "../auth/permissions";
import { tasksCol, autoClose } from "./taskService";
import { itemKey } from "./tasks";

const TasksContext = createContext({ mine: [], teamOpen: [], members: [], openByKey: new Map(), ready: false });
const EMPTY = [];

export function TasksProvider({ children }) {
  const { user, isEditorOrHigher, isLeadOrHigher, roles } = useAuth();
  const { rows, ready: rowsReady } = useBook();
  const uid = user?.uid;
  const canWork = !!uid && isEditorOrHigher();
  const lead = !!uid && isLeadOrHigher();
  const [mine, setMine] = useState(null);
  const [teamOpen, setTeamOpen] = useState(null);
  const [members, setMembers] = useState(EMPTY);

  useEffect(() => {
    setMine(null);
    if (!canWork) return undefined;
    return onSnapshot(
      query(tasksCol(), where("assigneeUid", "==", uid), where("status", "==", "open")),
      (s) => setMine(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (e) => { console.warn("My tasks not loaded:", e.message); setMine([]); }
    );
  }, [canWork, uid]);

  useEffect(() => {
    setTeamOpen(null);
    if (!canWork) return undefined;
    return onSnapshot(
      query(tasksCol(), where("status", "==", "open")),
      (s) => setTeamOpen(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (e) => { console.warn("Team tasks not loaded:", e.message); setTeamOpen([]); }
    );
  }, [canWork]);

  useEffect(() => {
    if (!lead) return;
    getDocs(collection(db, "users"))
      .then((s) => setMembers(
        s.docs
          .map((d) => ({ uid: d.id, ...d.data() }))
          .filter((u) => !u.disabled && isEditorOrHigherFn(u, roles))
          .map((u) => ({ uid: u.uid, name: displayNameOf(u), email: (u.email || "").toLowerCase(), role: u.role, photo: u.profileImageURL || "" }))
          .sort((a, b) => a.name.localeCompare(b.name))
      ))
      .catch((e) => console.warn("Team members not loaded:", e.message));
  }, [lead, roles]);

  // Auto-close: whatever this person may close (a lead: everyone's open tasks).
  const watch = lead ? teamOpen : mine;
  const rowsById = useMemo(() => (rowsReady && rows ? new Map(rows.map((r) => [String(r.id), r])) : null), [rows, rowsReady]);
  const latest = useRef({ watch, rowsById });
  latest.current = { watch, rowsById };
  const watchKey = (watch || []).map((t) => t.id).sort().join(",");
  useEffect(() => {
    if (!watchKey) return undefined;
    const run = () => autoClose(latest.current.watch || [], latest.current.rowsById).catch((e) => console.warn("Task check failed:", e.message));
    run();
    const t = setInterval(run, 5 * 60 * 1000);
    return () => clearInterval(t);
  }, [watchKey, !!rowsById]); // eslint-disable-line react-hooks/exhaustive-deps

  const value = useMemo(() => {
    const list = teamOpen || mine || EMPTY;
    return {
      mine: mine || EMPTY,
      teamOpen: teamOpen || EMPTY,
      members,
      // itemKey -> open task (everyone's)
      openByKey: new Map(list.map((t) => [t.itemKey || itemKey(t.kind, t.itemId), t])),
      ready: mine !== null,
      lead,
    };
  }, [mine, teamOpen, members, lead]);

  return <TasksContext.Provider value={value}>{children}</TasksContext.Provider>;
}

/** { mine, teamOpen, members, openByKey, ready, lead } */
export const useTasks = () => useContext(TasksContext);
