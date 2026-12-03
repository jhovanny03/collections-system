// src/tasks/Assign.jsx
// The assign controls the queue pages use (Case Setup, MyCase Review, Data quality):
//   const a = useAssign();                   selection, open tasks, the dialogs
//   list.filter((x) => a.keep(kind, x.id))   the queue list without items assigned to someone else
//   <AssignBar a={a} items={allItems} />     the section's assignment queue (leads; billing sees
//                                            a line saying how many teammates have)
//   <AssignCheck a={a} item={item} />        a row's checkbox (leads only)
//   <AssigneeChip a={a} kind id />           who it is assigned to (leads: everyone; billing: "you")
// Items are { kind, itemId, title, subtitle, link } (helpers in src/tasks/tasks.js). Pass
// AssignBar every item of the section (search applied, assigned ones included): it splits
// them into "To assign" and "Assigned".
import React, { useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Alert, Avatar, Box, Button, Card, Checkbox, Chip, Collapse, Dialog, DialogActions, DialogContent, DialogTitle, Divider, FormControlLabel,
  IconButton, MenuItem, Stack, Switch, Tab, Tabs, TextField, Tooltip, Typography,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import AssignmentIndRounded from "@mui/icons-material/AssignmentIndRounded";
import CloseRounded from "@mui/icons-material/CloseRounded";
import ExpandLessRounded from "@mui/icons-material/ExpandLessRounded";
import ExpandMoreRounded from "@mui/icons-material/ExpandMoreRounded";
import StickyNote2Outlined from "@mui/icons-material/StickyNote2Outlined";
import { useAuth } from "../auth/useAuth";
import { useTasks } from "./TasksProvider";
import { assignItems, removeTasks } from "./taskService";
import { dueLabel, hiddenFromQueue, isOverdue, itemKey, splitEvenly } from "./tasks";

const OPEN_KEY = "assignQueueOpen";
const SHOWN_ROWS = 150;

export function useAssign() {
  const { openByKey, lead, members, teamOpen } = useTasks();
  const { user } = useAuth();
  const [params] = useSearchParams();
  // The item a link points at (My tasks, Team) stays in the list even when assigned.
  const pinned = params.get("item") || params.get("focus") || "";
  const [selected, setSelected] = useState(() => new Map()); // itemKey -> item
  const [dialog, setDialog] = useState(null); // items being assigned
  const [toast, setToast] = useState("");
  const [showAssigned, setShowAssigned] = useState(false);
  const uid = user?.uid;
  return useMemo(() => {
    const taskOf = (kind, id) => openByKey.get(itemKey(kind, id)) || null;
    const load = {};
    for (const t of teamOpen) load[t.assigneeUid] = (load[t.assigneeUid] || 0) + 1;
    return {
      lead,
      uid,
      members,
      openByKey,
      load,
      selected,
      taskOf,
      /** Stays in the queue list: not assigned to someone else (or the list shows everything). */
      keep: (kind, id) => showAssigned || (pinned && String(id) === pinned) || !hiddenFromQueue(taskOf(kind, id), uid),
      showAssigned,
      setShowAssigned,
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
    };
  }, [lead, uid, members, openByKey, teamOpen, selected, dialog, toast, showAssigned, pinned]);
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

/**
 * The section's assignment queue. Leads: "To assign" (pick a person per item, tick several
 * and assign them, or split them evenly) and "Assigned" (by person: move or unassign).
 * Billing: one line saying how many items teammates have (they left this list).
 * `items`: every item of the section, assigned ones included.
 */
export function AssignBar({ a, items = [], sx }) {
  const theme = useTheme();
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== "0");
  const [view, setView] = useState("todo");
  const [busy, setBusy] = useState({});
  const [split, setSplit] = useState(null);
  const [error, setError] = useState("");
  const toAssign = items.filter((it) => !a.taskOf(it.kind, it.itemId));
  const assigned = items.map((it) => a.taskOf(it.kind, it.itemId)).filter(Boolean);

  if (!a.lead) {
    const others = assigned.filter((t) => t.assigneeUid !== a.uid).length;
    if (!others) return null;
    return (
      <Typography variant="caption" color="text.secondary" fontWeight={700} sx={{ display: "block", mb: 1, ...sx }}>
        {others} item{others === 1 ? " is" : "s are"} assigned to teammates and left this list.
      </Typography>
    );
  }

  const n = a.selected.size;
  const person = (uid) => a.members.find((m) => m.uid === uid);
  const toggleOpen = () => setOpen((v) => { localStorage.setItem(OPEN_KEY, v ? "0" : "1"); return !v; });
  const run = async (key, fn, msg) => {
    setBusy((b) => ({ ...b, [key]: true }));
    setError("");
    try {
      await fn();
      a.setToast(msg);
    } catch (e) {
      console.error(e);
      setError(e.message || "Could not save.");
    } finally {
      setBusy((b) => ({ ...b, [key]: false }));
    }
  };
  const quick = (it, uid) => {
    const p = person(uid);
    if (!p) return;
    if (a.isSelected(it)) a.toggle(it);
    run(itemKey(it.kind, it.itemId), () => assignItems([it], p, {}, a.openByKey), `${it.title} assigned to ${p.name}.`);
  };
  const unassign = (t) => run(t.itemKey || itemKey(t.kind, t.itemId), () => removeTasks([t]), `${t.title} is back in the queue.`);

  // Assigned, by person (most open first).
  const byPerson = [...assigned.reduce((m, t) => {
    const g = m.get(t.assigneeUid) || { uid: t.assigneeUid, name: t.assigneeName || "?", tasks: [] };
    g.tasks.push(t);
    return m.set(t.assigneeUid, g);
  }, new Map()).values()].sort((x, y) => y.tasks.length - x.tasks.length || x.name.localeCompare(y.name));

  const tone = n ? theme.palette.secondary.main : theme.palette.primary.main;
  return (
    <>
      <Card variant="outlined" sx={{ mb: 1.5, borderRadius: 2.5, borderColor: n ? alpha(theme.palette.secondary.main, 0.5) : "divider", overflow: "hidden", ...sx }}>
        <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap" sx={{ px: 1.5, py: 0.75, bgcolor: alpha(tone, n ? 0.1 : 0.04) }}>
          <AssignmentIndRounded fontSize="small" color={n ? "secondary" : "primary"} />
          <Typography variant="body2" fontWeight={800}>Assignment queue</Typography>
          <Chip size="small" label={`${toAssign.length} to assign`} color={toAssign.length ? "warning" : "success"} variant="outlined" sx={{ fontWeight: 800 }}
            onClick={() => { setView("todo"); if (!open) toggleOpen(); }} />
          <Chip size="small" label={`${assigned.length} assigned`} variant="outlined" sx={{ fontWeight: 800 }}
            onClick={() => { setView("assigned"); if (!open) toggleOpen(); }} />
          <Box sx={{ flex: 1 }} />
          {n > 0 && (
            <>
              <Typography variant="body2" fontWeight={800}>{n} selected</Typography>
              <Button size="small" onClick={a.clear}>Clear</Button>
              <Button size="small" onClick={() => setSplit([...a.selected.values()])}>Split evenly…</Button>
              <Button size="small" variant="contained" color="secondary" onClick={() => a.openDialog([...a.selected.values()])}>Assign {n}…</Button>
            </>
          )}
          <Button size="small" color="inherit" onClick={toggleOpen} endIcon={open ? <ExpandLessRounded /> : <ExpandMoreRounded />}>{open ? "Hide" : "Show"}</Button>
        </Stack>

        <Collapse in={open} unmountOnExit>
          <Divider />
          <Tabs value={view} onChange={(_, v) => setView(v)} sx={{ minHeight: 36, px: 1, "& .MuiTab-root": { minHeight: 36, py: 0.5, fontWeight: 800 } }}>
            <Tab value="todo" label={`To assign (${toAssign.length})`} />
            <Tab value="assigned" label={`Assigned (${assigned.length})`} />
          </Tabs>
          <Divider />
          {error && <Alert severity="error" sx={{ m: 1 }} onClose={() => setError("")}>{error}</Alert>}

          {view === "todo" && (
            <>
              {toAssign.length === 0 ? (
                <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>Everything here is assigned.</Typography>
              ) : (
                <>
                  <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap" sx={{ px: 1.5, py: 0.75 }}>
                    <Button size="small" onClick={() => a.selectAll(toAssign)}>Select all ({toAssign.length})</Button>
                    <Button size="small" onClick={() => setSplit(toAssign)}>Split all evenly…</Button>
                    <Typography variant="caption" color="text.secondary">Pick a person on a row to assign it now, or tick rows and assign them together.</Typography>
                  </Stack>
                  <Box sx={{ maxHeight: 340, overflowY: "auto", borderTop: 1, borderColor: "divider" }}>
                    {toAssign.slice(0, SHOWN_ROWS).map((it) => {
                      const key = itemKey(it.kind, it.itemId);
                      return (
                        <Stack key={key} direction="row" spacing={1} alignItems="center" sx={{ px: 1, py: 0.5, borderBottom: 1, borderColor: "divider", opacity: busy[key] ? 0.5 : 1 }}>
                          <Checkbox size="small" checked={a.isSelected(it)} onChange={() => a.toggle(it)} sx={{ p: 0.5 }}
                            inputProps={{ "aria-label": `Select ${it.title}` }} />
                          <Box sx={{ minWidth: 0, flex: 1 }}>
                            <Typography variant="body2" fontWeight={800} noWrap>{it.title}</Typography>
                            {it.subtitle && <Typography variant="caption" color="text.secondary" noWrap component="div">{it.subtitle}</Typography>}
                          </Box>
                          <TextField select size="small" value="" disabled={!!busy[key] || !a.members.length} onChange={(e) => quick(it, e.target.value)}
                            SelectProps={{ displayEmpty: true, renderValue: () => (busy[key] ? "Saving…" : "Assign to…") }}
                            sx={{ width: 170, flex: "none", "& .MuiSelect-select": { py: 0.6, fontSize: 13, fontWeight: 700 } }}>
                            {a.members.map((m) => (
                              <MenuItem key={m.uid} value={m.uid}>
                                <Stack direction="row" spacing={1} alignItems="center">
                                  <Avatar src={m.photo} sx={{ width: 22, height: 22, fontSize: 11 }}>{m.name.slice(0, 1)}</Avatar>
                                  <span>{m.name}</span>
                                  <Typography variant="caption" color="text.secondary">· {a.load[m.uid] || 0} open</Typography>
                                </Stack>
                              </MenuItem>
                            ))}
                          </TextField>
                        </Stack>
                      );
                    })}
                    {toAssign.length > SHOWN_ROWS && (
                      <Typography variant="caption" color="text.secondary" sx={{ display: "block", p: 1.5 }}>
                        And {toAssign.length - SHOWN_ROWS} more: use "Select all" or "Split all evenly" to include them.
                      </Typography>
                    )}
                  </Box>
                </>
              )}
            </>
          )}

          {view === "assigned" && (
            <>
              {byPerson.length === 0 ? (
                <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>Nothing here is assigned yet.</Typography>
              ) : (
                <Box sx={{ maxHeight: 380, overflowY: "auto" }}>
                  {byPerson.map((g) => {
                    const late = g.tasks.filter((t) => isOverdue(t)).length;
                    return (
                      <Box key={g.uid}>
                        <Stack direction="row" spacing={1} alignItems="center" sx={{ px: 1.5, py: 0.75, bgcolor: alpha(theme.palette.text.primary, 0.04), borderBottom: 1, borderColor: "divider" }}>
                          <Avatar src={person(g.uid)?.photo} sx={{ width: 24, height: 24, fontSize: 12 }}>{g.name.slice(0, 1)}</Avatar>
                          <Typography variant="body2" fontWeight={800}>{g.uid === a.uid ? `${g.name} (you)` : g.name}</Typography>
                          <Typography variant="caption" color="text.secondary" fontWeight={700}>{g.tasks.length} here · {a.load[g.uid] || 0} open in all</Typography>
                          {late > 0 && <Chip size="small" color="error" label={`${late} overdue`} sx={{ fontWeight: 800 }} />}
                        </Stack>
                        {g.tasks.map((t) => {
                          const key = t.itemKey || itemKey(t.kind, t.itemId);
                          const due = dueLabel(t);
                          return (
                            <Stack key={t.id} direction="row" spacing={1} alignItems="center" sx={{ pl: 4.5, pr: 1, py: 0.5, borderBottom: 1, borderColor: "divider", opacity: busy[key] ? 0.5 : 1 }}>
                              <Box sx={{ minWidth: 0, flex: 1 }}>
                                <Typography variant="body2" fontWeight={800} noWrap>{t.title}</Typography>
                                <Typography variant="caption" color="text.secondary" noWrap component="div">
                                  {[t.subtitle, `assigned ${String(t.assignedAt || "").slice(0, 10)}`].filter(Boolean).join(" · ")}
                                </Typography>
                              </Box>
                              {t.note && <Tooltip title={`Note: ${t.note}`}><StickyNote2Outlined fontSize="small" color="action" /></Tooltip>}
                              {due && <Chip size="small" label={due} color={isOverdue(t) ? "error" : "default"} variant={isOverdue(t) ? "filled" : "outlined"} sx={{ fontWeight: 800 }} />}
                              <Button size="small" disabled={!!busy[key]} onClick={() => a.openDialog([{ kind: t.kind, itemId: t.itemId, title: t.title, subtitle: t.subtitle, link: t.link }])}>Move</Button>
                              <Tooltip title="Unassign (back to the queue)">
                                <span><IconButton size="small" disabled={!!busy[key]} onClick={() => unassign(t)} aria-label={`Unassign ${t.title}`}><CloseRounded fontSize="small" /></IconButton></span>
                              </Tooltip>
                            </Stack>
                          );
                        })}
                      </Box>
                    );
                  })}
                </Box>
              )}
              <FormControlLabel sx={{ px: 1.5, py: 0.5 }}
                control={<Switch size="small" checked={a.showAssigned} onChange={(e) => a.setShowAssigned(e.target.checked)} />}
                label={<Typography variant="body2">Also show assigned items in the list below</Typography>} />
            </>
          )}
        </Collapse>
      </Card>
      {a.toast && <Alert severity="success" onClose={() => a.setToast("")} sx={{ mb: 1.5 }}>{a.toast}</Alert>}
      <AssignDialogHost a={a} />
      {split && (
        <SplitDialog items={split} members={a.members} load={a.load} openByKey={a.openByKey} onClose={() => setSplit(null)}
          onDone={(msg) => { setSplit(null); a.clear(); a.setToast(msg); }} />
      )}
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

/** Share items out between the people ticked: whoever has the least open work gets the next one. */
export function SplitDialog({ items, members, load = {}, openByKey, onClose, onDone }) {
  const billing = members.filter((m) => m.role === "editor");
  const [picked, setPicked] = useState(() => new Set((billing.length ? billing : members).map((m) => m.uid)));
  const [balance, setBalance] = useState(true);
  const [dueDate, setDueDate] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const people = members.filter((m) => picked.has(m.uid));
  const plan = splitEvenly(items, people, balance ? load : {});
  const flip = (uid) => setPicked((s) => {
    const n = new Set(s);
    if (n.has(uid)) n.delete(uid);
    else n.add(uid);
    return n;
  });

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      for (const p of people) {
        const list = plan.get(p.uid) || [];
        if (list.length) await assignItems(list, p, { dueDate, note }, openByKey);
      }
      onDone(`${items.length} item${items.length === 1 ? "" : "s"} split between ${people.map((p) => `${p.name} (${(plan.get(p.uid) || []).length})`).join(", ")}.`);
    } catch (e) {
      console.error(e);
      setError(e.message || "Could not assign.");
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Split {items.length} item{items.length === 1 ? "" : "s"} evenly</DialogTitle>
      <DialogContent dividers>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>Between:</Typography>
        <Stack sx={{ mb: 1 }}>
          {members.map((m) => (
            <FormControlLabel key={m.uid} control={<Checkbox size="small" checked={picked.has(m.uid)} onChange={() => flip(m.uid)} />}
              label={
                <Stack direction="row" spacing={1} alignItems="center">
                  <span>{m.name}</span>
                  <Typography variant="caption" color="text.secondary">{load[m.uid] || 0} open now</Typography>
                  {picked.has(m.uid) && <Chip size="small" color="secondary" label={`+${(plan.get(m.uid) || []).length}`} sx={{ fontWeight: 800 }} />}
                </Stack>
              } />
          ))}
        </Stack>
        <FormControlLabel control={<Switch size="small" checked={balance} onChange={(e) => setBalance(e.target.checked)} />}
          label={<Typography variant="body2">Count the work they already have</Typography>} sx={{ mb: 2 }} />
        <Stack spacing={2}>
          <TextField label="Due date (optional)" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} InputLabelProps={{ shrink: true }} />
          <TextField label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} multiline minRows={2} inputProps={{ maxLength: 500 }} />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={saving || !people.length}>{saving ? "Saving…" : "Assign"}</Button>
      </DialogActions>
    </Dialog>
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
