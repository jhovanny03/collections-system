// src/ClientDashboard/AmountChanges.jsx
// Client page, Plan & invoices tab: the one place to change what a client pays per month,
// for every plan (src/billing/amountChange.js). Shows exactly which months change before
// saving. Replaces Installment Settings and the plan adjustments card.
import React, { useMemo, useState } from "react";
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, InputAdornment, Stack, TextField, Typography,
} from "@mui/material";
import { doc, updateDoc } from "firebase/firestore";
import db from "../firebase";
import { getActor } from "../auth/actor";
import { parseDate, todayYMD } from "../utils/dates";
import { amountTargets, amountChangeUpdates, removeAdjustmentUpdates, previewChange, stretches } from "../billing/amountChange";
import { monthName } from "./ProfileOverview";
import { Section } from "../ui/kit";

const money = (n) => `$${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const pad2 = (n) => String(n).padStart(2, "0");
const thisYm = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`; };
const addMonths = (ym, n) => { const [y, m] = ym.split("-").map(Number); const i = y * 12 + m - 1 + n; return `${Math.floor(i / 12)}-${pad2((i % 12) + 1)}`; };
const prevYm = (ym) => { const [y, m] = ym.split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${pad2(m - 1)}`; };

function ChangeDialog({ client, target, onClose, onSaved }) {
  const [form, setForm] = useState({ amount: "", start: thisYm(), months: "", note: "" });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const change = { ...form, months: form.months === "" ? null : Number(form.months), by: getActor().name };
  const valid = Number(form.amount) > 0 && /^\d{4}-\d{2}$/.test(form.start);
  const rows = useMemo(() => (valid ? previewChange(client, target.key, change, prevYm(form.start), 8) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, target.key, form.amount, form.start, form.months, valid]);
  const changed = rows.filter((r) => r.after !== null && r.after !== r.before);

  const save = async () => {
    setError("");
    try {
      const updates = amountChangeUpdates(client, target.key, change);
      setSaving(true);
      const now = new Date().toISOString();
      await updateDoc(doc(db, "clients", client.id), { ...updates, updatedAt: now, lastChangeAt: now, lastActivity: "edited" });
      onSaved();
    } catch (e) {
      console.error(e);
      setError(e.message || "Could not save.");
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={saving ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>
        Change the monthly amount
        <Typography variant="body2" color="text.secondary">{target.label}</Typography>
      </DialogTitle>
      <DialogContent dividers>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5}>
          <TextField size="small" label="New monthly amount" type="number" autoFocus value={form.amount} onChange={set("amount")} fullWidth
            InputProps={{ startAdornment: <InputAdornment position="start">$</InputAdornment> }} />
          <TextField size="small" label="Starting" type="month" value={form.start} onChange={set("start")} InputLabelProps={{ shrink: true }} fullWidth />
          <TextField size="small" label="For how many months" type="number" value={form.months} onChange={set("months")} fullWidth
            placeholder="blank = from then on" InputLabelProps={{ shrink: true }} inputProps={{ min: 1 }} />
        </Stack>
        <TextField size="small" label="Reason" value={form.note} onChange={set("note")} fullWidth sx={{ mt: 1.5 }} placeholder="e.g. lost job, agreed on the call" />
        <Typography variant="overline" color="text.secondary" display="block" sx={{ mt: 2 }}>What changes</Typography>
        {!valid ? (
          <Typography variant="body2" color="text.secondary">Enter the amount and the month to see the months that change.</Typography>
        ) : (
          <>
            <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 1, mt: 0.5 }}>
              {rows.map((r) => {
                const on = r.after !== null && r.after !== r.before;
                return (
                  <Box key={r.ym} sx={{ border: 1, borderColor: on ? "secondary.main" : "divider", bgcolor: on ? "action.selected" : "transparent", borderRadius: 2, px: 1.25, py: 0.75 }}>
                    <Typography variant="caption" color="text.secondary">{monthName(r.ym)}</Typography>
                    <Typography variant="body2" fontWeight={800}>{money(r.after ?? r.before)}</Typography>
                    {on && <Typography variant="caption" color="text.secondary" sx={{ textDecoration: "line-through" }}>{money(r.before)}</Typography>}
                  </Box>
                );
              })}
            </Box>
            <Typography variant="body2" sx={{ mt: 1.25 }}>
              {changed.length
                ? form.months
                  ? `${form.months} month${Number(form.months) === 1 ? "" : "s"} at ${money(form.amount)}, ${monthName(form.start)} through ${monthName(addMonths(form.start, Number(form.months) - 1))}; the months after go back to what they were.`
                  : `${money(form.amount)} a month from ${monthName(form.start, true)} on.`
                : "These months already have that amount."}
            </Typography>
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={saving || !valid || !changed.length}>{saving ? "Saving…" : "Save change"}</Button>
      </DialogActions>
    </Dialog>
  );
}

export default function AmountChanges({ client, editor }) {
  const targets = useMemo(() => amountTargets(client), [client]);
  const [open, setOpen] = useState(null);
  const [error, setError] = useState("");
  if (!targets.length) return null;

  const remove = async (t, i) => {
    const a = t.plan.adjustments[i];
    if (!window.confirm(`Take back this change (${money(a.amount)} from ${monthName(a.start)})? Those months go back to the plan amount.`)) return;
    setError("");
    try {
      const now = new Date().toISOString();
      await updateDoc(doc(db, "clients", client.id), { ...removeAdjustmentUpdates(client, t.key, i), updatedAt: now, lastChangeAt: now, lastActivity: "edited" });
    } catch (e) {
      console.error(e);
      setError("Could not take the change back.");
    }
  };

  return (
    <Section title="Monthly amounts" subtitle="Due on the 15th. A change applies to the months you choose; the plan ends when its total is paid.">
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      <Stack spacing={2.5}>
        {targets.map((t) => {
          const list = stretches(t.view, 36);
          return (
            <Box key={t.key + t.index}>
              <Stack direction="row" spacing={1} alignItems="center" justifyContent="space-between" flexWrap="wrap" useFlexGap>
                <Typography variant="subtitle1" fontWeight={800}>{t.label}</Typography>
                {editor && <Button size="small" variant="contained" onClick={() => setOpen(t)}>Change the monthly amount</Button>}
              </Stack>
              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mt: 1 }}>
                {list.map((s, i) => (
                  <Chip key={i} variant="outlined" label={`${money(s.amount)} · ${i === list.length - 1 ? `from ${monthName(s.from)}` : s.from === s.to ? monthName(s.from) : `${monthName(s.from)} – ${monthName(s.to)}`}`} />
                ))}
              </Stack>
              {t.managed && (t.plan.adjustments || []).length > 0 && (
                <Stack spacing={0.5} sx={{ mt: 1.25 }}>
                  {t.plan.adjustments.map((a, i) => (
                    <Stack key={i} direction="row" spacing={1} alignItems="center">
                      <Typography variant="body2">
                        {money(a.amount)} {a.months ? `for ${a.months} month${a.months === 1 ? "" : "s"} from ${monthName(a.start)}` : `from ${monthName(a.start)} on`}
                        {a.note ? ` · ${a.note}` : ""}
                        <Typography component="span" variant="caption" color="text.secondary">{a.by ? ` · ${a.by}` : ""}{parseDate(a.at) ? `, ${todayYMD(parseDate(a.at))}` : ""}</Typography>
                      </Typography>
                      {editor && <Button size="small" color="inherit" onClick={() => remove(t, i)}>Take back</Button>}
                    </Stack>
                  ))}
                </Stack>
              )}
            </Box>
          );
        })}
      </Stack>
      {open && <ChangeDialog client={client} target={open} onClose={() => setOpen(null)} onSaved={() => setOpen(null)} />}
    </Section>
  );
}
