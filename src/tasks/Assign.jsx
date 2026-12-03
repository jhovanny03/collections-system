// src/tasks/Assign.jsx
// The assign controls the queue pages use (Case Setup, MyCase Review, Data quality):
//   const a = useAssign();                   selection, open tasks, the dialog
//   <AssignBar a={a} items={shownItems} />   "Select all shown", "Assign N…" (leads only)
//   <AssignCheck a={a} item={item} />        a row's checkbox (leads only)
//   <AssigneeChip a={a} kind id />           who it is assigned to (leads: everyone; billing: "you")
// Items are { kind, itemId, title, subtitle, link } (helpers in src/tasks/tasks.js).
import React, { useMemo, useRef, useState } from "react";
import {
  Alert, Avatar, Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField, Tooltip, Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import AssignmentIndRounded from "@mui/icons-material/AssignmentIndRounded";
import { useAuth } from "../auth/useAuth";
import { useTasks } from "./TasksProvider";
import { assignItems, removeTasks } from "./taskService";
import { dueLabel, isOverdue, itemKey } from "./tasks";

export function useAssign() {
  const { openByKey, lead, members } = useTasks();
  const { user } = useAuth();
  const [selected, setSelected] = useState(() => new Map()); // itemKey -> item
  const [dialog, setDialog] = useState(null); // items being assigned
  const [toast, setToast] = useState("");
  return useMemo(() => ({
    lead,
    uid: user?.uid,
    members,
    openByKey,
    selected,
    taskOf: (kind, id) => openByKey.get(itemKey(kind, id)) || null,
    isSelected: (item) => selected.has(itemKey(item.kind, item.itemId)),
    toggle: (item) => setSelected((m) => {
      const n = new Map(m);
      const k = itemKey(item.kind, item.itemId);
      if (n.has(k)) n.delete(k);
      else n.set(k, item);
      return n;
    }),
    selectAll: (items) => setSelected((m) => {
      const n = new Map(m);
      items.forEach((it) => n.set(itemKey(it.kind, it.itemId), it));
      return n;
    }),
    clear: () => setSelected(new Map()),
    openDialog: (items) => setDialog(items),
    dialog,
    closeDialog: () => setDialog(null),
    toast,
    setToast,
  }), [lead, user, members, openByKey, selected, dialog, toast]);
}

/**
 * The row a task link points at (?focus=<id>): highlighted, scrolled into view once.
 * Spread `focusRow(id)` on a TableRow.
 */
export function useFocusRow(focus) {
  const done = useRef(false);
  return (id) => (focus && String(id) === focus
    ? { selected: true, ref: (el) => { if (el && !done.current) { done.current = true; el.scrollIntoView({ block: "center", behavior: "smooth" }); } } }
    : {});
}

/** Checkbox for one row (team leads only). */
export function AssignCheck({ a, item, sx }) {
  if (!a.lead) return null;
  return (
    <Checkbox size="small" checked={a.isSelected(item)} onChange={() => a.toggle(item)} onClick={(e) => e.stopPropagation()}
      inputProps={{ "aria-label": `Select ${item.title} to assign` }} sx={{ p: 0.5, ...sx }} />
  );
}

/** Who the item is assigned to. Billing sees only their own. */
export function AssigneeChip({ a, kind, id, sx }) {
  const t = a.taskOf(kind, id);
  if (!t) return null;
  const mineToo = t.assigneeUid === a.uid;
  if (!a.lead && !mineToo) return null;
  const late = isOverdue(t);
  const due = dueLabel(t);
  const label = `${mineToo ? "Assigned to you" : t.assigneeName}${due ? ` · ${due}` : ""}`;
  return (
    <Tooltip title={[`Assigned by ${t.assignedByName || "?"} on ${String(t.assignedAt || "").slice(0, 10)}`, t.note ? `Note: ${t.note}` : ""].filter(Boolean).join(" · ")}>
      <Chip size="small" icon={<AssignmentIndRounded />} label={label} color={late ? "error" : mineToo ? "secondary" : "info"} variant={late ? "filled" : "outlined"}
        onClick={a.lead ? (e) => { e.stopPropagation(); a.openDialog([{ kind, itemId: id, title: t.title, subtitle: t.subtitle, link: t.link }]); } : undefined}
        sx={{ fontWeight: 800, maxWidth: 280, ...sx }} />
    </Tooltip>
  );
}

/** Selection bar + the assign dialog (leads only). `items`: the items shown right now. */
export function AssignBar({ a, items = [], sx }) {
  const theme = useTheme();
  if (!a.lead) return null;
  const n = a.selected.size;
  const unassigned = items.filter((it) => !a.taskOf(it.kind, it.itemId));
  return (
    <>
      <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap"
        sx={{ px: 1.5, py: 0.75, mb: 1.5, borderRadius: 2.5, bgcolor: n ? alpha(theme.palette.secondary.main, 0.1) : alpha(theme.palette.primary.main, 0.04), border: 1, borderColor: n ? alpha(theme.palette.secondary.main, 0.4) : "divider", ...sx }}>
        <AssignmentIndRounded fontSize="small" color={n ? "secondary" : "action"} />
        <Typography variant="body2" fontWeight={800} sx={{ mr: 1 }}>
          {n ? `${n} selected` : "Assign work: tick items, then assign them to someone"}
        </Typography>
        {items.length > 0 && (
          <Button size="small" onClick={() => a.selectAll(items)}>Select all shown ({items.length})</Button>
        )}
        {unassigned.length > 0 && unassigned.length !== items.length && (
          <Button size="small" onClick={() => a.selectAll(unassigned)}>Select unassigned ({unassigned.length})</Button>
        )}
        {n > 0 && (
          <>
            <Button size="small" onClick={a.clear}>Clear</Button>
            <Button size="small" variant="contained" color="secondary" onClick={() => a.openDialog([...a.selected.values()])}>Assign {n}…</Button>
          </>
        )}
      </Stack>
      {a.toast && <Alert severity="success" onClose={() => a.setToast("")} sx={{ mb: 1.5 }}>{a.toast}</Alert>}
      <AssignDialogHost a={a} />
    </>
  );
}

function AssignDialogHost({ a }) {
  if (!a.dialog) return null;
  return (
    <AssignDialog
      items={a.dialog}
      members={a.members}
      openByKey={a.openByKey}
      onClose={a.closeDialog}
      onDone={(msg) => { a.closeDialog(); a.clear(); a.setToast(msg); }}
    />
  );
}

/** Pick a person, an optional due date and note. Also unassigns. */
export function AssignDialog({ items, members, openByKey, onClose, onDone }) {
  // Read once when the dialog opens: the live list changes while saving.
  const [existing] = useState(() => items.map((it) => openByKey.get(itemKey(it.kind, it.itemId))).filter(Boolean));
  const first = existing[0];
  const [uid, setUid] = useState(existing.length === items.length && first ? first.assigneeUid : "");
  const [dueDate, setDueDate] = useState(existing.length === 1 && items.length === 1 ? first.dueDate || "" : "");
  const [note, setNote] = useState(existing.length === 1 && items.length === 1 ? first.note || "" : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const person = members.find((m) => m.uid === uid);

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      await assignItems(items, person, { dueDate, note }, openByKey);
      onDone(`${items.length} item${items.length === 1 ? "" : "s"} assigned to ${person.name}.`);
    } catch (e) {
      console.error(e);
      setError(e.message || "Could not assign.");
      setSaving(false);
    }
  };
  const unassign = async () => {
    setSaving(true);
    setError("");
    try {
      await removeTasks(existing);
      onDone(`${existing.length} item${existing.length === 1 ? "" : "s"} unassigned.`);
    } catch (e) {
      setError(e.message || "Could not unassign.");
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle>
        Assign {items.length === 1 ? items[0].title : `${items.length} items`}
        {items.length === 1 && items[0].subtitle && <Typography variant="body2" color="text.secondary">{items[0].subtitle}</Typography>}
      </DialogTitle>
      <DialogContent dividers>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {existing.length > 0 && (
          <Alert severity="info" sx={{ mb: 2 }}>
            {existing.length === 1 && items.length === 1
              ? `Assigned to ${first.assigneeName} by ${first.assignedByName || "?"}. Saving moves it.`
              : `${existing.length} of these are already assigned. Saving moves them to the person you pick.`}
          </Alert>
        )}
        <Stack spacing={2}>
          <TextField select label="Assign to" value={uid} onChange={(e) => setUid(e.target.value)} fullWidth autoFocus
            helperText={members.length ? "" : "Loading the billing team…"}>
            {members.map((m) => (
              <MenuItem key={m.uid} value={m.uid}>
                <Stack direction="row" spacing={1} alignItems="center">
                  <Avatar src={m.photo} sx={{ width: 24, height: 24, fontSize: 12 }}>{m.name.slice(0, 1)}</Avatar>
                  <span>{m.name}</span>
                </Stack>
              </MenuItem>
            ))}
          </TextField>
          <TextField label="Due date (optional)" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} InputLabelProps={{ shrink: true }} />
          <TextField label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} multiline minRows={2} inputProps={{ maxLength: 500 }} />
        </Stack>
        {items.length > 1 && (
          <Box sx={{ mt: 2, maxHeight: 160, overflowY: "auto" }}>
            {items.map((it) => (
              <Typography key={itemKey(it.kind, it.itemId)} variant="caption" display="block" color="text.secondary" noWrap>• {it.title}{it.subtitle ? ` · ${it.subtitle}` : ""}</Typography>
            ))}
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        {existing.length > 0 && <Button color="error" onClick={unassign} disabled={saving} sx={{ mr: "auto" }}>Unassign{existing.length > 1 ? ` ${existing.length}` : ""}</Button>}
        <Button onClick={onClose} disabled={saving}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={saving || !person}>{saving ? "Saving…" : "Assign"}</Button>
      </DialogActions>
    </Dialog>
  );
}
