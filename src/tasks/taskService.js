// src/tasks/taskService.js
// Reading and writing `tasks` (see src/tasks/tasks.js for what a task is).
// Task fields:
//   kind, queue, itemId, itemKey, title, subtitle, link
//   assigneeUid, assigneeName, assigneeEmail
//   assignedByUid, assignedByName, assignedAt (ISO), dueDate ("YYYY-MM-DD" or ""), note
//   status "open" | "done"; doneAt (ISO), doneBy, doneByUid, doneHow "auto" | "manual", doneReason
// Leads and up create, reassign and remove tasks; the person a task is assigned to can only
// mark it done or reopen it (firestore.rules).
import { collection, deleteField, doc, getDoc, updateDoc, writeBatch } from "firebase/firestore";
import db from "../firebase";
import { getActor } from "../auth/actor";
import { KINDS, itemKey, stillInQueue } from "./tasks";

export const tasksCol = () => collection(db, "tasks");

/**
 * Assign items to one person. Items that already have an open task are reassigned (same
 * task, new person); the rest get a new task. `openByKey`: itemKey -> open task.
 */
export async function assignItems(items, assignee, { dueDate = "", note = "" } = {}, openByKey = new Map()) {
  const me = getActor();
  const at = new Date().toISOString();
  const who = {
    assigneeUid: assignee.uid,
    assigneeName: assignee.name,
    assigneeEmail: (assignee.email || "").toLowerCase(),
    assignedByUid: me.uid,
    assignedByName: me.name,
    assignedAt: at,
    dueDate: dueDate || "",
    note: String(note || "").trim(),
  };
  for (let i = 0; i < items.length; i += 400) {
    const batch = writeBatch(db);
    for (const it of items.slice(i, i + 400)) {
      const key = itemKey(it.kind, it.itemId);
      const existing = openByKey.get(key);
      if (existing) {
        batch.update(doc(db, "tasks", existing.id), { ...who, ...(existing.assigneeUid !== assignee.uid ? { reassignedFrom: existing.assigneeName || "" } : {}) });
      } else {
        batch.set(doc(tasksCol()), {
          kind: it.kind,
          queue: KINDS[it.kind].queue,
          itemId: String(it.itemId),
          itemKey: key,
          title: it.title || "",
          subtitle: it.subtitle || "",
          link: it.link || "",
          ...who,
          status: "open",
        });
      }
    }
    await batch.commit();
  }
}

export function markDone(task, how = "manual", reason = "") {
  const me = getActor();
  return updateDoc(doc(db, "tasks", task.id), {
    status: "done",
    doneAt: new Date().toISOString(),
    doneBy: how === "auto" ? "Left the queue" : me.name,
    doneByUid: me.uid,
    doneHow: how,
    doneReason: reason || (how === "auto" ? KINDS[task.kind]?.done || "Left the queue" : "Marked done"),
  });
}

export function reopen(task) {
  return updateDoc(doc(db, "tasks", task.id), {
    status: "open",
    doneAt: deleteField(),
    doneBy: deleteField(),
    doneByUid: deleteField(),
    doneHow: deleteField(),
    doneReason: deleteField(),
  });
}

export async function removeTasks(tasks) {
  for (let i = 0; i < tasks.length; i += 400) {
    const batch = writeBatch(db);
    tasks.slice(i, i + 400).forEach((t) => batch.delete(doc(db, "tasks", t.id)));
    await batch.commit();
  }
}

/**
 * Close open tasks whose item has left its queue. `rowsById`: the prepared rows by client id
 * (null while they load: data-quality tasks are then left alone). Returns how many closed.
 */
export async function autoClose(openTasks, rowsById) {
  let closed = 0;
  await Promise.all(
    openTasks.map(async (t) => {
      const k = KINDS[t.kind];
      if (!k) return;
      let src;
      if (k.source === "doc") {
        try {
          const s = await getDoc(doc(db, k.collection, t.itemId));
          src = { exists: s.exists(), data: s.exists() ? s.data() : null };
        } catch {
          return;
        }
      } else {
        if (!rowsById) return;
        src = { row: rowsById.get(t.itemId) || null };
      }
      if (stillInQueue(t.kind, src) === false) {
        try {
          await markDone(t, "auto");
          closed++;
        } catch (e) {
          console.warn("Task auto-close failed:", e.message);
        }
      }
    })
  );
  return closed;
}
